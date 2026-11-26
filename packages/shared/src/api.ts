// 畫面用的介面 window.<PRODUCT.apiName>（docs/03 §2）
// 第 1 階段只開放這些功能；之後的階段照 03 §2 逐步加上
import type { ChatEvent } from './events.js';
import { PRODUCT } from './product.js';

/** Agent 的狀態（03 §5）：運作中、重新啟動中、無法啟動 */
export type AgentStatus = 'running' | 'restarting' | 'failed';

export interface ChatSendArgs {
  /** 對話 ID；新對話可以不填 */
  threadId?: string;
  text: string;
}

export interface ChatSendResult {
  runId: string;
  threadId: string;
}

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  electron: string;
}

/** 取消訂閱 */
export type Unsubscribe = () => void;

export interface AppApi {
  chat: {
    send(args: ChatSendArgs): Promise<ChatSendResult>;
    stop(runId: string): Promise<void>;
    onEvent(handler: (event: ChatEvent) => void): Unsubscribe;
  };
  app: {
    info(): Promise<AppInfo>;
    onAgentStatus(handler: (status: AgentStatus) => void): Unsubscribe;
    restartAgent(): Promise<void>;
    openLogsFolder(): Promise<void>;
  };
}

/** preload 開放的功能清單（Main 也用這份檢查畫面送來的請求） */
export const RENDERER_FUNCTIONS = [
  'chat.send',
  'chat.stop',
  'app.info',
  'app.restartAgent',
  'app.openLogsFolder',
] as const;
export type RendererFunction = (typeof RENDERER_FUNCTIONS)[number];

/** IPC 頻道名稱（畫面 ↔ Main） */
export const CHANNELS = {
  invoke: 'app:invoke',
  chatEvent: 'chat:event',
  agentStatus: 'app:agentStatus',
} as const;

/** 畫面取得介面：不寫死名稱，從產品設定讀 */
export function getApi(): AppApi {
  const api = (globalThis as unknown as Record<string, AppApi | undefined>)[PRODUCT.apiName];
  if (!api) throw new Error('找不到 window.' + PRODUCT.apiName + '，preload 沒有載入');
  return api;
}
