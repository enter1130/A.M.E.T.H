// Agent 的進入點：在 Electron 的 utilityProcess 裡執行（Main 用 utilityProcess.fork 啟動）
// 用 process.parentPort 跟 Main 收發訊息（docs/03 §3.1）；第 2 階段起用 Mastra 產生回答
import type { AgentChatSendArgs, IpcMessage, LlmConfig } from '@projecta/shared';
import { HEARTBEAT_FN } from '@projecta/shared';
import { createLogger } from '@projecta/shared/node';
import { ChatQueue } from './chat-queue.js';
import { MastraService } from './mastra-service.js';
import { createRouter, NO_REPLY, type Handler } from './router.js';

const port = process.parentPort;
const log = createLogger(process.env.AGENT_LOG_DIR || '.', 'agent');
const post = (m: IpcMessage) => port.postMessage(m);
const DEBUG = process.env.AGENT_DEBUG === '1';

// 測試用工具 ping 只在自動測試（--selftest）時有，平常開發時 LLM 看不到
const svc = new MastraService({
  dataDir: process.env.AGENT_DATA_DIR || '.',
  debugTools: process.env.AGENT_TEST_TOOLS === '1',
});
svc.onError = (err) => log.error('回答收尾時出錯', { name: (err as Error)?.name });
const chat = new ChatQueue<AgentChatSendArgs>((event) => post({ kind: 'evt', event }), {
  runner: svc.runner,
  describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  // 只記錯誤種類，不記內容（08 §3）
  onRunnerError: (err) => log.error('回答時發生未預期的錯誤', { name: (err as Error)?.name }),
});

type WithResource = { resourceId: string; threadId?: string; title?: string };
const need = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !v) throw new Error(`缺少 ${what}`);
  return v;
};

const handlers: Record<string, Handler> = {
  [HEARTBEAT_FN]: () => 'pong',
  'chat.send': (args) => {
    const a = args as AgentChatSendArgs;
    if (typeof a?.text !== 'string' || !a.text.trim()) throw new Error('訊息不能是空的');
    need(a.resourceId, 'resourceId');
    if (!a.llm?.model) throw new Error('還沒設定 LLM');
    return chat.send(a);
  },
  'chat.stop': (args) => {
    chat.stop(String((args as { runId?: string })?.runId ?? ''));
    return undefined;
  },
  'threads.list': (args) => svc.listThreads(need((args as WithResource)?.resourceId, 'resourceId')),
  'threads.get': (args) => {
    const a = args as WithResource;
    return svc.getThread(need(a?.threadId, 'threadId'), need(a?.resourceId, 'resourceId'));
  },
  'threads.delete': (args) => {
    const a = args as WithResource;
    return svc.deleteThread(need(a?.threadId, 'threadId'), need(a?.resourceId, 'resourceId'));
  },
  'threads.rename': (args) => {
    const a = args as WithResource;
    return svc.renameThread(need(a?.threadId, 'threadId'), need(a?.resourceId, 'resourceId'), String(a?.title ?? ''));
  },
  'providers.test': (args) => svc.testProvider((args as { llm: LlmConfig }).llm),
  'providers.catalog': () => svc.catalog(),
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
  if (m?.kind !== 'req') return; // Agent 向 Main 發的請求，回覆還用不到
  const reply = await handle(m);
  if (reply) post(reply);
});

log.info('Agent 啟動', { pid: process.pid, debug: DEBUG });
process.on('uncaughtException', (err) => {
  log.error('Agent 發生未處理的錯誤', { name: err.name }); // 不記訊息：可能含有 Key 或對話內容
  process.exit(1);
});
