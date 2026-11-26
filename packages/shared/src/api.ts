// 畫面用的介面 window.<PRODUCT.apiName>（docs/03 §2）
// 照 03 §2 逐步開放：第 1 階段 chat、app；第 2 階段加 threads、providers、profiles、一般設定
import type { ChatEvent } from './events.js';
import type {
  AppSettings,
  CatalogProvider,
  ModelChoice,
  Profile,
  ProfileUpdate,
  ProviderInfo,
  ProviderInput,
  ProviderTestResult,
  ThreadMessage,
  ThreadSummary,
} from './models.js';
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
  threads: {
    list(): Promise<ThreadSummary[]>;
    get(threadId: string): Promise<ThreadMessage[]>;
    delete(threadId: string): Promise<void>;
    rename(threadId: string, title: string): Promise<void>;
    /** 目前的對話；新對話時是 null（03 §7） */
    getCurrent(): Promise<string | null>;
    setCurrent(threadId: string | null): Promise<void>;
    onCurrentChanged(handler: (threadId: string | null) => void): Unsubscribe;
  };
  providers: {
    list(): Promise<ProviderInfo[]>;
    save(input: ProviderInput): Promise<string>;
    delete(providerId: string): Promise<void>;
    setApiKey(providerId: string, key: string): Promise<void>;
    setModel(choice: ModelChoice): Promise<void>;
    test(providerId: string): Promise<ProviderTestResult>;
    catalog(): Promise<CatalogProvider[]>;
  };
  profiles: {
    getCurrent(): Promise<Profile>;
    update(update: ProfileUpdate): Promise<void>;
  };
  app: {
    info(): Promise<AppInfo>;
    onAgentStatus(handler: (status: AgentStatus) => void): Unsubscribe;
    restartAgent(): Promise<void>;
    openLogsFolder(): Promise<void>;
    getSettings(): Promise<AppSettings>;
    finishOnboarding(): Promise<void>;
  };
}

/** preload 開放的功能清單（Main 也用這份檢查畫面送來的請求） */
export const RENDERER_FUNCTIONS = [
  'chat.send',
  'chat.stop',
  'threads.list',
  'threads.get',
  'threads.delete',
  'threads.rename',
  'threads.getCurrent',
  'threads.setCurrent',
  'providers.list',
  'providers.save',
  'providers.delete',
  'providers.setApiKey',
  'providers.setModel',
  'providers.test',
  'providers.catalog',
  'profiles.getCurrent',
  'profiles.update',
  'app.info',
  'app.restartAgent',
  'app.openLogsFolder',
  'app.getSettings',
  'app.finishOnboarding',
] as const;
export type RendererFunction = (typeof RENDERER_FUNCTIONS)[number];

/** IPC 頻道名稱（畫面 ↔ Main） */
export const CHANNELS = {
  invoke: 'app:invoke',
  chatEvent: 'chat:event',
  agentStatus: 'app:agentStatus',
  currentThread: 'threads:currentChanged',
} as const;

/** 畫面取得介面：不寫死名稱，從產品設定讀 */
export function getApi(): AppApi {
  const api = (globalThis as unknown as Record<string, AppApi | undefined>)[PRODUCT.apiName];
  if (!api) throw new Error('找不到 window.' + PRODUCT.apiName + '，preload 沒有載入');
  return api;
}
