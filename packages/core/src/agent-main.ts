// Agent 的進入點：在 Electron 的 utilityProcess 裡執行（Main 用 utilityProcess.fork 啟動）
// 用 process.parentPort 跟 Main 收發訊息（docs/03 §3.1）；用 Mastra 產生回答
import type {
  AgentChatSendArgs,
  Base64Image,
  IpcMessage,
  LlmConfig,
  McpServerConfig,
  ResolvePathArgs,
  SuspendedRunsArgs,
} from '@projecta/shared';
import type { Decision } from '@projecta/tools';
import { HEARTBEAT_FN, UserError } from '@projecta/shared';
import { assistantFilesRoot, createLogger } from '@projecta/shared/node';
import { ChatQueue } from './chat-queue.js';
import { createMainBridge } from './main-bridge.js';
import { MastraService } from './mastra-service.js';
import { catalog, testProvider } from './providers.js';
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
// 圖片超過上限：請 Main 縮小（Electron 的 nativeImage 只有 Main 能用，技術驗證 80）；MCP 的圖、授權資料夾的圖同一個（全面檢查 08E-27）
svc.shrinkImage = (data) => bridge.request('images.shrink', { data }) as Promise<Base64Image | null>;
svc.mcp.shrinkImage = svc.shrinkImage;
svc.onError = (err) => log.error('回答收尾時出錯', { name: (err as Error)?.name });
// 每次呼叫模型的計時和大小（只有數字，不含內容，08 §3；2026-11-30 查「送出到開始思考很慢」）
svc.onModelCall = (t) => log.info('呼叫模型', { ...t });
// 每一步怎麼結束（結束原因、伺服器原本回的、token 數；技術驗證 51）
svc.onStepFinish = (s) => log.info('這一步結束', { ...s });
svc.onOrganize = (phase) =>
  log.info({ start: '開始整理之前的對話', end: '整理完之前的對話', failed: '整理之前的對話失敗' }[phase]);
const chat = new ChatQueue<AgentChatSendArgs>(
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
    // 排隊中的也記下來（App 關掉時還在，10 §6.3）
    queued: svc.queued,
    dropped: svc.dropped,
  },
);

type WithResource = { resourceId: string; threadId?: string; title?: string };

/** App 的資料夾（跟每次 chat.send 帶的 appDataDir 同一個） */
const APP_DIR = process.env.AGENT_APP_DIR || '.';
/** 暫停中的回答屬於哪個個人檔案（App 重開後找回來的，停止時要用） */
const parkedResource = new Map<string, string>();
/**
 * 停止 App 重開後找回來、還沒有設定的暫停回答（按停止、刪除對話、刪除個人檔案）：接回並馬上中止（技術驗證 21 D），
 * 不會再呼叫模型、不執行工具也不碰檔案，所以只需要對話和個人檔案；工具用空的白名單、助理的資料夾的上一層建。
 * 這次 Agent 執行期間才暫停的用它自己的設定（ChatQueue.stop）
 */
const stopArgs = (threadId: string, resourceId: string): AgentChatSendArgs => ({
  threadId,
  text: '',
  resourceId,
  llm: { kind: 'openai-compatible', providerName: '', model: 'stopped', vision: false, reasoning: false },
  maxSteps: 1,
  nickname: '',
  assistantName: '',
  folders: [],
  ownFolder: assistantFilesRoot(APP_DIR),
  appDataDir: APP_DIR,
});
const stopArgsOf = (runId: string, threadId: string) => stopArgs(threadId, parkedResource.get(runId) ?? '');

/** App 重開、Agent 重新啟動後：把暫停中的回答放回佇列（09 §21 決定 ④）；處理請求前先做完 */
const ready = svc.parkedRuns().then(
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
  if (typeof v !== 'string' || !v) throw new Error(`App 出錯了：請求少了 ${what}`);
  return v;
};

const handlers: Record<string, Handler> = {
  [HEARTBEAT_FN]: () => 'pong',
  'chat.send': async (args) => {
    const a = args as AgentChatSendArgs;
    // 一定要有問題；只有附件不能送（10 §6.4，2026-11-26）
    if (typeof a?.text !== 'string' || !a.text.trim()) throw new UserError('訊息不能是空的');
    need(a.resourceId, 'resourceId');
    if (!a.llm?.model) throw new UserError('還沒設定 LLM');
    if (a.threadId) await svc.checkSendTo(a.threadId, a.resourceId);
    // 排進佇列就回；附件在回答開始時讀（07 §4.6、技術驗證 30）
    return chat.send(a);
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
    const run = chat.waitingFor(a?.runId, a?.toolCallId);
    if (!run || !a?.decision || a.decision === 'stopped') throw new UserError('這個確認已經結束了');
    if (!a.args?.llm?.model) throw new UserError('還沒設定 LLM');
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
    return { dropped: chat.stop(runId, run ? stopArgsOf(runId, run.threadId) : undefined) === 'dropped' };
  },
  // 暫停中、等使用者確認的回答（Main 用它還原確認卡、任務的 24 小時；09 §21 決定 ④）
  'chat.suspended': (args) => svc.suspendedRuns(args as SuspendedRunsArgs, APP_DIR),
  'threads.list': (args) => svc.listThreads(need((args as WithResource)?.resourceId, 'resourceId')),
  'threads.get': (args) => {
    const a = args as WithResource;
    return svc.getThread(need(a?.threadId, 'threadId'), need(a?.resourceId, 'resourceId'));
  },
  // 設定頁加入、移除授權資料夾（全面檢查 13）：進行中的回答移除了的就不能再讀寫
  'folders.changed': (args) => {
    const a = args as WithResource & { folders?: unknown };
    const folders = Array.isArray(a?.folders) ? a.folders.filter((x): x is string => typeof x === 'string') : [];
    svc.setFolders(need(a?.resourceId, 'resourceId'), folders);
  },
  // 回答裡的樹裡路徑連結（全面檢查）：Main 開檔前請 Agent 用這個對話的掛載樹換成電腦上的位置
  'files.resolve': (args) => {
    const a = args as ResolvePathArgs;
    need(a?.resourceId, 'resourceId');
    need(a?.threadId, 'threadId');
    need(a?.path, 'path');
    return svc.resolvePath(a, APP_DIR);
  },
  // 設成目前的對話之前（全面檢查 12）：已經有的對話要是這個個人檔案的（跟送出同一個檢查）
  'threads.check': (args) => {
    const a = args as WithResource;
    return svc.checkSendTo(need(a?.threadId, 'threadId'), need(a?.resourceId, 'resourceId'));
  },
  'threads.delete': async (args) => {
    const a = args as WithResource;
    const threadId = need(a?.threadId, 'threadId');
    const resourceId = need(a?.resourceId, 'resourceId');
    // 先確認是這個個人檔案的，再停回答、清狀態（全面檢查 02-10）
    await svc.owned(threadId, resourceId);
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
  'providers.test': (args) => testProvider((args as { llm: LlmConfig }).llm),
  'providers.catalog': () => catalog(),
  // MCP（07 §7.3、03 §3.8）：Main 給所有個人檔案有啟用的伺服器；連線在背景做，狀態用事件通知
  'mcp.configure': (args) => {
    const servers = (args as { servers?: McpServerConfig[] })?.servers;
    if (!Array.isArray(servers)) throw new Error('MCP 設定不正確');
    svc.mcp!.configure(servers);
    return svc.mcp!.statuses();
  },
  // 這條連線讀到的工具（連上時 Main 拿去存，UI-36 ①）
  'mcp.listTools': (args) => {
    const a = args as { serverId?: string; profileId?: string };
    return svc.mcp!.listTools(need(a?.serverId, 'serverId'), need(a?.profileId, 'profileId'));
  },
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
    const a = args as { serverId?: string; profileId?: string };
    svc.mcp!.reconnect(need(a?.serverId, 'serverId'), need(a?.profileId, 'profileId'));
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
    const a = args as WithResource & { text?: unknown; base?: unknown };
    if (typeof a?.text !== 'string' || (a.base !== undefined && typeof a.base !== 'string'))
      throw new Error('記憶的內容不正確');
    return svc.updateMemory(need(a.resourceId, 'resourceId'), a.text, a.base);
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
