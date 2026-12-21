// Main 和 Agent 之間的訊息（docs/03 §3）
// 透過 utilityProcess 內建的訊息通道傳送；分成請求、回覆、事件三種
import type { ChatEvent } from './events.js';
import type { McpStatus } from './mcp.js';

/** 請求：雙向（Main → Agent，或 Agent → Main） */
export interface IpcRequest {
  kind: 'req';
  id: number;
  /** 功能名稱，例如 chat.send */
  fn: string;
  args?: unknown;
}

/** 回覆：跟請求相反的方向，帶同一個 id */
export type IpcReply =
  | { kind: 'res'; id: number; ok: true; result?: unknown }
  | { kind: 'res'; id: number; ok: false; error: { code: IpcErrorCode; message: string } };

/** 事件：Agent → Main，Main 轉給所有視窗 */
interface IpcEvent {
  kind: 'evt';
  event: ChatEvent;
}

/** MCP 伺服器狀態改變：Agent → Main，Main 轉給畫面的 mcp.onStatusChanged（03 §3.8；不屬於回答事件） */
interface IpcMcpStatus {
  kind: 'mcpStatus';
  status: McpStatus;
}

export type IpcMessage = IpcRequest | IpcReply | IpcEvent | IpcMcpStatus;

export type IpcErrorCode =
  | 'timeout' // 助理沒有回應（逾時）
  | 'agentRestarted' // 助理已重新啟動，請重試
  | 'agentUnavailable' // Agent 無法啟動或正在重新啟動
  | 'notAllowed' // 不在白名單的功能
  | 'unknownFunction' // 沒有這個功能
  | 'rejected' // Main 擋下來（使用者看得懂的原因：名稱重複、時間已經過了…），訊息就是原因
  | 'failed'; // 處理時出錯

/**
 * 逾時（03 §3.5）：一般 10 秒；要比較久的列在下面（全部在這裡，不在呼叫的地方另外寫）。
 * chat.send 排進佇列就回（附件在回答裡讀，技術驗證 30），也是 10 秒。Agent 真的卡住由心跳判斷，不靠這個逾時
 */
export const REQUEST_TIMEOUT_MS = 10_000;
const LONG_REQUEST_TIMEOUT_MS: Readonly<Record<string, number>> = {
  'providers.test': 30_000,
  // 刪除個人檔案：停止回答、刪對話、清記憶（09 §8）
  'profiles.purge': 60_000,
  // 助理請 Main 移到資源回收筒：大的資料夾、很多個檔案要比較久（全面檢查 01-19：原本 10 秒逾時後 Main 還在刪）
  'files.trash': 120_000,
};
export const timeoutFor = (fn: string): number => LONG_REQUEST_TIMEOUT_MS[fn] ?? REQUEST_TIMEOUT_MS;

/** 心跳（03 §5.1）：每 10 秒一次，連續 3 次沒回應就判定卡住 */
export const HEARTBEAT_FN = 'sys.ping';
export const HEARTBEAT_INTERVAL_MS = 10_000;
export const HEARTBEAT_MAX_MISSES = 3;

/** 重新啟動（03 §5.3）：1 分鐘內當掉 3 次就停止自動重啟 */
export const CRASH_WINDOW_MS = 60_000;
export const CRASH_MAX_IN_WINDOW = 3;

/** Agent 可以向 Main 發的請求（03 §3.7 白名單）；不在這裡的一律拒絕 */
export const AGENT_TO_MAIN_ALLOWED = [
  'files.trash',
  'tasks.list',
  // 對話中修改、刪除前拿那一筆，刪除（09 §29）
  'tasks.get',
  'tasks.remove',
  // 可以改內容的卡片按了之後，工具用改好的內容存（09 §21 決定 ③）
  'tasks.save',
  'skills.save',
  // 對話中查看、修改、刪除 Skill（UI-42）
  'skills.list',
  'skills.get',
  'skills.remove',
  // MCP 的 OAuth（09 §13）：保存登入資料（Main 加密）、用系統瀏覽器打開登入網址
  'mcp.saveAuth',
  'mcp.openAuthUrl',
  // MCP 工具回傳的圖片超過上限：請 Main 用 Electron 的 nativeImage 縮小（Agent 那邊沒有，技術驗證 80）
  'images.shrink',
] as const;
export type AgentToMainFn = (typeof AGENT_TO_MAIN_ALLOWED)[number];
export const isAgentToMainFn = (fn: string): fn is AgentToMainFn =>
  (AGENT_TO_MAIN_ALLOWED as readonly string[]).includes(fn);

/** 錯誤碼給使用者看的訊息 */
export const IPC_ERROR_MESSAGES: Readonly<Record<IpcErrorCode, string>> = {
  timeout: '助理沒有回應',
  agentRestarted: '助理已重新啟動，請重試',
  agentUnavailable: '助理目前無法使用',
  notAllowed: '不允許的功能',
  unknownFunction: '沒有這個功能',
  rejected: '內容不正確',
  failed: '處理時發生錯誤',
};
