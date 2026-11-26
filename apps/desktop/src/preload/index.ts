// preload：畫面和 Main 之間唯一的窗口，只開放 window.<介面名稱> 這組功能（docs/03 §2）
// 視窗開了 sandbox，這裡只能用 electron 的 contextBridge、ipcRenderer
import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';
import {
  CHANNELS,
  PRODUCT,
  type AgentStatus,
  type AppApi,
  type ChatEvent,
  type RendererFunction,
} from '@projecta/shared';

type Envelope = { ok: true; result?: unknown } | { ok: false; error: { code: string; message: string } };

async function invoke<T>(fn: RendererFunction, args?: unknown): Promise<T> {
  const r = (await ipcRenderer.invoke(CHANNELS.invoke, fn, args)) as Envelope;
  if (!r.ok) throw new Error(r.error.message);
  return r.result as T;
}

function subscribe<T>(channel: string, handler: (v: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, v: T) => handler(v);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

// Agent 狀態：記住最後一次，畫面晚一點訂閱也拿得到目前狀態
let lastStatus: AgentStatus | null = null;
ipcRenderer.on(CHANNELS.agentStatus, (_e, s: AgentStatus) => {
  lastStatus = s;
});

const api: AppApi = {
  chat: {
    send: (args) => invoke('chat.send', args),
    stop: (runId) => invoke('chat.stop', { runId }),
    onEvent: (handler) => subscribe<ChatEvent>(CHANNELS.chatEvent, handler),
  },
  app: {
    info: () => invoke('app.info'),
    onAgentStatus: (handler) => {
      if (lastStatus) handler(lastStatus);
      return subscribe<AgentStatus>(CHANNELS.agentStatus, handler);
    },
    restartAgent: () => invoke('app.restartAgent'),
    openLogsFolder: () => invoke('app.openLogsFolder'),
  },
};

contextBridge.exposeInMainWorld(PRODUCT.apiName, api);
