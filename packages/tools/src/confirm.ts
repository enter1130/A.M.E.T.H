// 執行前的確認（docs/07 §3.2、04 §5、09 §21）：所有會問使用者的工具都呼叫同一個 confirm
// - 不用問（安全、這個對話按過「一律允許」、任務預先允許）：直接放行
// - 要問：用 Mastra 原生的 suspend 暫停這次回答（狀態存進資料庫，App 重開也接得回來，技術驗證 21），confirm 回 null，工具直接結束這次執行
// - 接回時 Mastra 會再執行一次工具，這次 confirm 回使用者的回覆（可以改內容的卡片，改好的內容在 content）
// 工具在 confirm 之前不能做有副作用的事：暫停時會執行兩次
import type { ApprovalInput, ApprovalLogin } from '@projecta/shared';

/** 三種等級：安全（不問）、需確認（可以「一律允許」，只在這個對話有效）、危險（每次都問，不接受「一律允許」） */
export type ToolLevel = 'safe' | 'confirm' | 'danger';
/**
 * 問使用者的種類：等級（執行前確認），或 login：MCP 伺服器的登入過期，要重新驗證身分才能執行（技術驗證 40、UI-14），
 * 或 input：MCP 伺服器執行工具時要你填資料（技術驗證 45）。
 * login、input 每次都問、不接受「一律允許」，任務的預先允許也不算
 */
export type ConfirmLevel = ToolLevel | 'login' | 'input';

/** 要重新驗證身分的 MCP 伺服器（login 才有）：跟事件裡的同一個型別 */
export type LoginTarget = ApprovalLogin;
/** 使用者的回覆；stopped：等的時候按了停止 */
export type Decision = 'allow' | 'allowAlways' | 'deny' | 'stopped';

export interface Reply {
  decision: Decision;
  /** 可以改內容的卡片（新增 Skill、建立任務）：使用者改好的內容；input：填好的資料 */
  content?: unknown;
}

export interface ConfirmRequest {
  toolName: string;
  args: unknown;
  level: ConfirmLevel;
  /** 確認卡的標題，例如「搬移 4 個項目」 */
  reason: string;
  login?: LoginTarget;
  /** input：伺服器要填的資料 */
  input?: ApprovalInput;
  /** 暫停時跟著卡片存起來、接回時原樣拿回的（MCP 遠端工作的 ID 等，給工具自己用；不放使用者填的內容） */
  keep?: unknown;
}

/** 問使用者。回 null：這次回答暫停了，工具直接 return PAUSED */
export type Confirm = (ctx: unknown, req: ConfirmRequest) => Promise<Reply | null>;

/** 暫停時工具回傳的（只是讓這次執行結束，Mastra 不會交給模型）。工具不用宣告 suspendSchema / resumeSchema（技術驗證 21） */
export const PAUSED = { paused: true } as const;
/** 按了停止（執行前已經停止、或等確認時按停止）：給模型的結果 */
export const STOPPED = { error: '使用者已停止' } as const;

/**
 * 確認的結果 → 不能執行時要回的（暫停、已停止、拒絕）；可以執行回 null。所有會問的工具都用這一個（MCP、Workspace、檔案、任務、Skill）
 * @param denied 拒絕時給模型的話
 */
export function notAllowed(
  r: Reply | null,
  denied = '使用者拒絕了這個操作，沒有執行',
): typeof PAUSED | { error: string } | null {
  if (!r) return PAUSED;
  if (r.decision === 'stopped') return STOPPED;
  if (r.decision === 'deny') return { error: denied };
  return null;
}

export const toolCallIdOf = (ctx: unknown) =>
  String((ctx as { agent?: { toolCallId?: string } })?.agent?.toolCallId ?? '');
