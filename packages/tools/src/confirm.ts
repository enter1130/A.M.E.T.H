// 執行前的確認（docs/07 §3.2、04 §5、09 §21）：所有會問使用者的工具都呼叫同一個 confirm
// - 不用問（安全、這個對話按過「一律允許」、任務預先允許）：直接放行
// - 要問：用 Mastra 原生的 suspend 暫停這次回答（狀態存進資料庫，App 重開也接得回來，技術驗證 21），confirm 回 null，工具直接結束這次執行
// - 接回時 Mastra 會再執行一次工具，這次 confirm 回使用者的回覆（可以改內容的卡片，改好的內容在 content）
// 工具在 confirm 之前不能做有副作用的事：暫停時會執行兩次

/** 三種等級：安全（不問）、需確認（可以「一律允許」，只在這個對話有效）、危險（每次都問，不接受「一律允許」） */
export type ToolLevel = 'safe' | 'confirm' | 'danger';
/**
 * 問使用者的種類：等級（執行前確認），或 login：MCP 伺服器的登入過期，要重新驗證身分才能執行（技術驗證 40、UI-14）。
 * login 每次都問、不接受「一律允許」，任務的預先允許也不算
 */
export type ConfirmLevel = ToolLevel | 'login';

/** 要重新驗證身分的 MCP 伺服器（login 才有）：Main 用它在那個個人檔案登入，登入好了就接回 */
export interface LoginTarget {
  serverId: string;
  profileId?: string;
  /** 伺服器名稱（卡片、通知用） */
  server: string;
}
/** 使用者的回覆；stopped：等的時候按了停止 */
export type Decision = 'allow' | 'allowAlways' | 'deny' | 'stopped';

export interface Reply {
  decision: Decision;
  /** 可以改內容的卡片（新增 Skill、建立任務）：使用者改好的內容 */
  content?: unknown;
}

export interface ConfirmRequest {
  toolName: string;
  args: unknown;
  level: ConfirmLevel;
  /** 確認卡的標題，例如「搬移 4 個項目」 */
  reason: string;
  login?: LoginTarget;
}

/** 問使用者。回 null：這次回答暫停了，工具直接 return PAUSED */
export type Confirm = (ctx: unknown, req: ConfirmRequest) => Promise<Reply | null>;

/** 暫停時工具回傳的（只是讓這次執行結束，Mastra 不會交給模型）。工具不用宣告 suspendSchema / resumeSchema（技術驗證 21） */
export const PAUSED = { paused: true } as const;

export const toolCallIdOf = (ctx: unknown) =>
  String((ctx as { agent?: { toolCallId?: string } })?.agent?.toolCallId ?? '');
