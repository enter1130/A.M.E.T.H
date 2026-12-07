// Agent 的進入點：在 Electron 的 utilityProcess 裡執行（Main 用 utilityProcess.fork 啟動）
// 用 process.parentPort 跟 Main 收發訊息（docs/03 §3.1）；第 2 階段起用 Mastra 產生回答
import type { AgentChatSendArgs, IpcMessage, LlmConfig, McpServerConfig } from '@projecta/shared';
import type { Decision } from '@projecta/tools';
import { HEARTBEAT_FN } from '@projecta/shared';
import { createLogger } from '@projecta/shared/node';
import { ChatQueue } from './chat-queue.js';
import { createMainBridge } from './main-bridge.js';
import { buildUserInput, MastraService, type QueuedChatArgs } from './mastra-service.js';
import { McpManager } from './mcp.js';
import { createRouter, NO_REPLY, type Handler } from './router.js';

const port = process.parentPort;
const log = createLogger(process.env.AGENT_LOG_DIR || '.', 'agent');
const post = (m: IpcMessage) => port.postMessage(m);
const DEBUG = process.env.AGENT_DEBUG === '1';
export const bridge = createMainBridge(post);

// 測試用工具 ping 只在自動測試（--selftest）時有，平常開發時 LLM 看不到
const svc = new MastraService({
  dataDir: process.env.AGENT_DATA_DIR || '.',
  debugTools: process.env.AGENT_TEST_TOOLS === '1',
});
svc.bridge = bridge;
// MCP 伺服器的狀態改變：送給 Main，Main 轉給設定頁（03 §3.8）；不記錯誤內容
// OAuth（09 §13）：登入資料交給 Main 加密保存、登入網址請 Main 用系統瀏覽器打開
svc.mcp = new McpManager((status) => post({ kind: 'mcpStatus', status }), {
  save: (serverId, profileId, data) => bridge.request('mcp.saveAuth', { serverId, profileId, data }),
  open: (url) => bridge.request('mcp.openAuthUrl', { url }),
});
// 本機 MCP 程式的工作資料夾（Mastra 原生的 cwd；沒給時沿用 App 的資料夾，MCP 存的檔案會跑進 App 裡，技術驗證 27）
if (process.env.AGENT_MCP_DIR) svc.mcp.workDir = process.env.AGENT_MCP_DIR;
svc.onError = (err) => log.error('回答收尾時出錯', { name: (err as Error)?.name });
// 每次呼叫模型的計時和大小（只有數字，不含內容，08 §3；2026-11-30 查「送出到開始思考很慢」）
svc.onModelCall = (t) => log.info('呼叫模型', { ...t });
const chat = new ChatQueue<QueuedChatArgs>(
  (event) => {
    // 回答失敗寫進日誌（2026-11-27：之前沒記，事後查不到原因）。只記分類和詳細資訊（狀態碼、伺服器的原因，已遮掉 Key、限制長度），不記對話內容
    if (event.type === 'error') log.warn('回答失敗', { category: event.category, detail: event.detail });
    post({ kind: 'evt', event });
  },
  {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
    // 只記錯誤種類，不記內容（08 §3）
    onRunnerError: (err) => log.error('回答時發生未預期的錯誤', { name: (err as Error)?.name }),
  },
);

type WithResource = { resourceId: string; threadId?: string; title?: string };

/** 暫停中的回答屬於哪個個人檔案（App 重開後找回來的，停止時要用） */
const parkedResource = new Map<string, string>();
/**
 * 停止暫停中的回答（刪除對話、個人檔案，或 App 重開後找回來的按停止）：接回並馬上中止（技術驗證 21 D），
 * 不會再呼叫模型，所以只需要對話和個人檔案；工具用空的白名單建
 */
const stopArgs = (threadId: string, resourceId: string): QueuedChatArgs => ({
  threadId,
  text: '',
  resourceId,
  llm: { kind: 'openai-compatible', providerName: '', model: 'stopped', vision: false, reasoning: false },
  maxSteps: 1,
  nickname: '',
  assistantName: '',
  folders: [],
  appDataDir: process.env.AGENT_DATA_DIR || '.',
});
const stopArgsOf = (runId: string, threadId: string) => stopArgs(threadId, parkedResource.get(runId) ?? '');

/** App 重開、Agent 重新啟動後：把暫停中的回答放回佇列（09 §21 決定 ④）；處理請求前先做完 */
const ready = svc.suspendedRuns().then(
  (runs) => {
    for (const r of runs) {
      parkedResource.set(r.runId, r.resourceId);
      chat.adopt({ runId: r.runId, threadId: r.threadId, toolCallId: r.toolCallId });
    }
    if (runs.length) log.info('找回暫停中的回答', { count: runs.length });
  },
  (err: unknown) => log.error('找暫停中的回答時出錯', { name: (err as Error)?.name }),
);
const need = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !v) throw new Error(`缺少 ${what}`);
  return v;
};

const handlers: Record<string, Handler> = {
  [HEARTBEAT_FN]: () => 'pong',
  'chat.send': async (args) => {
    const a = args as AgentChatSendArgs;
    const files = Array.isArray(a?.attachments) ? a.attachments : [];
    // 一定要有問題；只有附件不能送（10 §6.4，2026-11-26）
    if (typeof a?.text !== 'string' || !a.text.trim()) throw new Error('訊息不能是空的');
    need(a.resourceId, 'resourceId');
    if (!a.llm?.model) throw new Error('還沒設定 LLM');
    // 附件先讀好（07 §4.6）：讀不到（例如掃描版 PDF）就整則不送，畫面顯示原因
    if (!files.length) return chat.send(a);
    return chat.send({ ...a, input: await buildUserInput(a.text, files) });
  },
  // 使用者回覆確認（04 §5、09 §21）：接回暫停中的回答。args：Main 依那個對話的個人檔案重新組的設定（App 重開後也接得回來）；
  // content：可以改內容的卡片改好的內容；seq：Main 手上這個回答最後的流水號
  'chat.respondApproval': (args) => {
    const a = args as {
      runId?: string;
      toolCallId?: string;
      decision?: Decision;
      content?: unknown;
      args?: AgentChatSendArgs;
      seq?: number;
    };
    const run = chat.parkedRuns().find((r) => r.runId === a?.runId || r.toolCallId === a?.toolCallId);
    if (!run || !a?.decision || a.decision === 'stopped') throw new Error('這個確認已經結束了');
    if (!a.args?.llm?.model) throw new Error('還沒設定 LLM');
    chat.respond(
      run.runId,
      { decision: a.decision, ...(a.content !== undefined ? { content: a.content } : {}) },
      a.args,
      a.seq,
    );
    parkedResource.delete(run.runId);
    return undefined;
  },
  'chat.stop': (args) => {
    const runId = String((args as { runId?: string })?.runId ?? '');
    const run = chat.parkedRuns().find((r) => r.runId === runId);
    chat.stop(runId, run ? stopArgsOf(runId, run.threadId) : undefined);
    return undefined;
  },
  // 暫停中、等使用者確認的回答（Main 用它還原確認卡、任務的 24 小時；09 §21 決定 ④）
  'chat.suspended': () => svc.suspendedRuns(),
  'threads.list': (args) => svc.listThreads(need((args as WithResource)?.resourceId, 'resourceId')),
  'threads.get': (args) => {
    const a = args as WithResource;
    return svc.getThread(need(a?.threadId, 'threadId'), need(a?.resourceId, 'resourceId'));
  },
  'threads.delete': async (args) => {
    const a = args as WithResource;
    const threadId = need(a?.threadId, 'threadId');
    const resourceId = need(a?.resourceId, 'resourceId');
    // 這個對話暫停中的回答一起停掉，不留在資料庫（09 §21）
    await chat.stopWhere(
      (r) => r.threadId === threadId,
      (t) => stopArgs(t, resourceId),
    );
    return svc.deleteThread(threadId, resourceId);
  },
  'threads.rename': (args) => {
    const a = args as WithResource;
    return svc.renameThread(need(a?.threadId, 'threadId'), need(a?.resourceId, 'resourceId'), String(a?.title ?? ''));
  },
  'providers.test': (args) => svc.testProvider((args as { llm: LlmConfig }).llm),
  'providers.catalog': () => svc.catalog(),
  // MCP（07 §7.3、03 §3.8）：Main 給所有個人檔案有啟用的伺服器；連線在背景做，狀態用事件通知
  'mcp.configure': (args) => {
    const servers = (args as { servers?: McpServerConfig[] })?.servers;
    if (!Array.isArray(servers)) throw new Error('MCP 設定不正確');
    svc.mcp!.configure(servers);
    return svc.mcp!.statuses();
  },
  'mcp.listTools': (args) => svc.mcp!.listTools(need((args as { serverId?: string })?.serverId, 'serverId')),
  // OAuth（09 §13）：Main 附上目前的個人檔案；登入只是開始，結果用狀態事件通知
  'mcp.login': (args) => {
    const a = args as { serverId?: string; profileId?: string };
    svc.mcp!.login(need(a?.serverId, 'serverId'), need(a?.profileId, 'profileId'));
    return undefined;
  },
  'mcp.cancelLogin': async (args) => {
    const a = args as { serverId?: string; profileId?: string };
    await svc.mcp!.cancelLogin(need(a?.serverId, 'serverId'), need(a?.profileId, 'profileId'));
    return undefined;
  },
  'mcp.logout': async (args) => {
    const a = args as { serverId?: string; profileId?: string };
    await svc.mcp!.logout(need(a?.serverId, 'serverId'), need(a?.profileId, 'profileId'));
    return undefined;
  },
  'mcp.reconnect': (args) => {
    svc.mcp!.reconnect(need((args as { serverId?: string })?.serverId, 'serverId'));
    return undefined;
  },
  // 刪除個人檔案（09 §8 決定 ③、10 §5.3）：停止它的回答 → 逐一刪對話 → 清空長期記憶；回傳刪掉的對話 ID（Main 刪附件）
  'profiles.purge': async (args) => {
    const resourceId = need((args as WithResource)?.resourceId, 'resourceId');
    const threads = await svc.listThreads(resourceId);
    const ids = new Set(threads.map((t) => t.id));
    await chat.stopWhere(
      (r) => ids.has(r.threadId) || r.args?.resourceId === resourceId,
      (t) => stopArgs(t, resourceId),
    );
    for (const t of threads) await svc.deleteThread(t.id, resourceId);
    await svc.updateMemory(resourceId, '');
    return { threadIds: threads.map((t) => t.id) };
  },
  // 長期記憶（07 §6.2）
  'memory.get': (args) => svc.getMemory(need((args as WithResource)?.resourceId, 'resourceId')),
  'memory.update': (args) => {
    const a = args as WithResource & { text?: unknown };
    if (typeof a?.text !== 'string') throw new Error('記憶的內容不正確');
    return svc.updateMemory(need(a.resourceId, 'resourceId'), a.text);
  },
  // 電腦使用習慣（09 §16）：Main 排程、保留正本；這裡只呼叫模型、換掉記憶的兩段
  'activity.summarize': (args) => {
    const a = args as { llm?: LlmConfig; kind?: string; input?: unknown };
    if (!a?.llm || (a.kind !== 'day' && a.kind !== 'week') || typeof a.input !== 'string')
      throw new Error('參數不正確');
    return svc.summarizeActivity({ llm: a.llm, kind: a.kind, input: a.input });
  },
  'activity.writeMemory': (args) => {
    const a = args as WithResource & { habits?: unknown; recent?: unknown };
    const list = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);
    return svc.writeActivityMemory({
      resourceId: need(a.resourceId, 'resourceId'),
      habits: list(a.habits),
      recent: list(a.recent),
    });
  },
};

// 測試用的功能：只有 Main 用 AGENT_DEBUG=1 啟動時才有（開發和自動測試用；正式版沒有）
if (DEBUG) {
  Object.assign(handlers, {
    'debug.crash': () => process.exit(3), // 模擬當掉
    'debug.hang': () => {
      // 模擬卡住：佔住執行緒，心跳也回不了
      for (;;) {
        /* 卡住 */
      }
    },
    'debug.ignore': () => NO_REPLY, // 模擬不回覆（測試逾時）
    // 第 3a 階段技術驗證：PDF、MCP
    'debug.spike3': async (args: unknown) => (await import('./testing/spike3.js')).spike3(args as never),
  } satisfies Record<string, Handler>);
}

const handle = createRouter(handlers);

port.on('message', async (e: { data: IpcMessage }) => {
  const m = e.data;
  // Agent 向 Main 發的請求，Main 的回覆
  if (m?.kind === 'res') return bridge.onReply(m);
  if (m?.kind !== 'req') return;
  await ready;
  const reply = await handle(m);
  if (reply) post(reply);
});

log.info('Agent 啟動', { pid: process.pid, debug: DEBUG });
process.on('uncaughtException', (err) => {
  log.error('Agent 發生未處理的錯誤', { name: err.name }); // 不記訊息：可能含有 Key 或對話內容
  process.exit(1);
});
