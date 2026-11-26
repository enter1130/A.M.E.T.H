// Agent 的進入點：在 Electron 的 utilityProcess 裡執行（Main 用 utilityProcess.fork 啟動）
// 用 process.parentPort 跟 Main 收發訊息（docs/03 §3.1）
import type { ChatSendArgs, IpcMessage } from '@projecta/shared';
import { HEARTBEAT_FN } from '@projecta/shared';
import { createLogger } from '@projecta/shared/node';
import { FakeAgent } from './fake-agent.js';
import { createRouter, NO_REPLY, type Handler } from './router.js';

const port = process.parentPort;
const log = createLogger(process.env.AGENT_LOG_DIR || '.', 'agent');
const post = (m: IpcMessage) => port.postMessage(m);

const agent = new FakeAgent((event) => post({ kind: 'evt', event }));

const handlers: Record<string, Handler> = {
  [HEARTBEAT_FN]: () => 'pong',
  'chat.send': (args) => agent.send(args as ChatSendArgs),
  'chat.stop': (args) => {
    agent.stop(String((args as { runId?: string })?.runId ?? ''));
    return undefined;
  },
};

// 測試用的功能：只有 Main 用 AGENT_DEBUG=1 啟動時才有（開發和自動測試用；正式版沒有）
if (process.env.AGENT_DEBUG === '1') {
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
  if (m?.kind !== 'req') return; // Agent 向 Main 發的請求，回覆在第 1 階段還用不到
  const reply = await handle(m);
  if (reply) post(reply);
});

log.info('Agent 啟動', { pid: process.pid, debug: process.env.AGENT_DEBUG === '1' });
process.on('uncaughtException', (err) => {
  log.error('Agent 發生未處理的錯誤', { message: err.message });
  process.exit(1);
});
