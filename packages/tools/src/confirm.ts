// 問使用者（docs/07 §3.2、04 §5、09 §21）：都用 Mastra 原生的機制（技術驗證 66），兩種：
// - 執行前的確認（搬移、刪除、寫入、MCP 工具…）：工具自己不問。每個工具說明自己要不要問、確認卡的標題（Describe），
//   core 用 Mastra 的 requireToolApproval 在執行前停下來，允許才執行（approveToolCall / declineToolCall）
// - 工具執行中的卡（askUser）：要把使用者改好、填好的內容帶回工具的（新增 Skill、建立任務、MCP 登入、MCP 要你填資料），
//   用 Mastra 的 suspend 暫停這次回答（狀態存進資料庫，App 重開也接得回來，技術驗證 21），接回時 Mastra 再執行一次工具
//   → 工具在 askUser 之前不能做有副作用的事
// 按了停止之後不會再執行工具（core 在 Mastra 的 beforeToolCall 擋），工具不用自己檢查「開始前已經停止」
import {
  APPROVAL_DECISIONS,
  type ApprovalDecision,
  type ApprovalInput,
  type ApprovalLogin,
  type ApprovalShow,
  UserError,
} from '@projecta/shared';

/** 三種等級：安全（不問）、需確認（可以「一律允許」，只在這個對話有效）、危險（每次都問，不接受「一律允許」） */
type ToolLevel = 'safe' | 'confirm' | 'danger';

/** 執行前要問使用者的工具：確認卡的等級和標題（不用問的沒有） */
export interface Ask {
  level: Exclude<ToolLevel, 'safe'>;
  /** 確認卡的標題，例如「搬移 4 個項目」 */
  reason: string;
  /** 確認卡要顯示的參數跟工具呼叫的不一樣時（例如修改任務：加上原本的內容） */
  args?: unknown;
  /** 任務預先允許清單裡的名稱，跟工具名稱不一樣時才寫（MCP 工具：mcpPreallowKey，09 §34） */
  allowKey?: string;
  /** 確認卡標題下面的說明（讀過外部內容後改成每次問時說原因，UI-27） */
  note?: string;
  /** 本來就每次都問（危險等級）的原因：卡上一行橘字（全面檢查） */
  warn?: string;
  /** 確認卡上這一步要做什麼（UI-33：送出的參數、搬到哪裡、寫入的內容） */
  show?: ApprovalShow;
}
/**
 * 這個工具呼叫要不要先問（工具名稱＋參數 → 等級和標題）；不是自己的工具、不用問的回 undefined（不用問，例如讀檔）。
 * 卡片已經跳出來之後（還原、接回）才算不出來的，見 core 的 approval.ts（當成危險）
 */
export type Describe = (toolName: string, args: unknown) => Ask | undefined | Promise<Ask | undefined>;

/** 按了停止、還沒開始做的工具：給模型和畫面的結果（跟做到一半被停止的同一種：stopped＋note） */
/** 刪除（檔案、任務、Skill）每次都問：卡上的那一行橘字 */
export const DELETE_WARN = '刪除每次都會問，不能一律允許。';

export const STOPPED_RESULT = { stopped: true, note: '使用者已停止' } as const;
/** 等確認時按停止：拒絕的原因（Mastra 的 declineToolCall） */
export const STOP_REASON = STOPPED_RESULT.note;
/** 使用者按了拒絕：給模型的原因 */
export const DENY_REASON = '使用者拒絕了這個操作，沒有執行';

/** 使用者的回覆；stopped：等的時候按了停止 */
export type Decision = ApprovalDecision | 'stopped';

export interface Reply {
  decision: Decision;
  /** 可以改內容的卡片（新增 Skill、建立任務）：使用者改好的內容；input：填好的資料 */
  content?: unknown;
}

/**
 * 工具執行中的卡（可以改內容的、登入、填資料）：使用者按的是「做」（建立、儲存、送出、登入好了）。
 * 只有允許才做：拒絕、等的時候按停止、看不懂的回覆都不做（這幾種卡沒有「一律允許」，接回前已經轉成允許）
 */
export const saidYes = (r: Reply): boolean => r.decision === 'allow';

/**
 * 工具執行中的卡的種類：danger（可以改內容的卡：新增 Skill、建立任務）、
 * login（MCP 伺服器的登入過期，要重新登入才能執行，技術驗證 40、UI-14）、input（MCP 伺服器執行工具時要你填資料，技術驗證 45）。
 * 都是每次都問、沒有「一律允許」
 */
type CardLevel = 'danger' | 'login' | 'input';

/** 工具執行中的卡：暫停時存下來給畫面的（Mastra 的 suspendPayload） */
export interface CardRequest {
  toolName: string;
  args: unknown;
  level: CardLevel;
  /** 卡的標題 */
  reason: string;
  /** 可以改內容的卡：上一次按了之後 Main 擋下來的原因（卡片帶著改過的內容再跳一次，見 saveFromCard） */
  problem?: string;
  /** 要重新登入的 MCP 伺服器（login 才有） */
  login?: ApprovalLogin;
  /** input：伺服器要填的資料 */
  input?: ApprovalInput;
  /** 暫停時跟著卡片存起來、接回時原樣拿回的（MCP 遠端工作的 ID 等，給工具自己用；不放使用者填的內容） */
  keep?: unknown;
}

const DECISIONS: readonly Decision[] = [...APPROVAL_DECISIONS, 'stopped'];

/** 接回時帶回來的（Mastra 的 resumeData）：不是我們的格式就不算回覆 */
export function asReply(v: unknown): Reply | null {
  const r = v as Reply | null;
  return r && typeof r === 'object' && DECISIONS.includes(r.decision) ? r : null;
}

type AgentCtx = {
  agent?: {
    toolCallId?: string;
    resumeData?: unknown;
    suspendPayload?: unknown;
    suspend?: (payload: unknown) => Promise<unknown>;
  };
};

/** 接回時：上一次暫停存的卡（Mastra 的 suspendPayload）；不是接回就沒有 */
export function parkedCard(ctx: unknown): Partial<CardRequest> | undefined {
  const a = (ctx as AgentCtx)?.agent;
  return asReply(a?.resumeData) ? ((a?.suspendPayload ?? {}) as Partial<CardRequest>) : undefined;
}

/**
 * 同一題：伺服器、說明、欄位都一樣。說明也要比：兩題的欄位長得一樣、只有說明不同時（「要請幾天假？」「哪一天開始？」），
 * 不比說明會把第一題的答案送給第二題
 */
const sameInput = (a?: ApprovalInput, b?: ApprovalInput) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);

/**
 * 工具執行中問使用者（Mastra 原生的 suspend / resumeData）。
 * 回 null：這次回答暫停了（卡片已經跳了），工具直接 return，Mastra 不會把這次的回傳交給模型；
 * 接回時 Mastra 再執行一次工具，這次回使用者的回覆（allow 或 deny；改好、填好的內容在 content）。
 * 同一個工具可能先後問不同的卡（登入後伺服器又要你填資料）：回覆只給同一種卡，別種的再跳一張
 */
export async function askUser(ctx: unknown, req: CardRequest): Promise<Reply | null> {
  const a = (ctx as AgentCtx)?.agent;
  const reply = asReply(a?.resumeData);
  const parked = parkedCard(ctx);
  if (reply && parked?.level === req.level) {
    // 填資料：接回後伺服器問的是別題（例如問完第一題接著問第二題）→ 拒絕，不再跳卡（不然兩題會輪流問下去；
    // 前一題的答案不存，技術驗證 45 之二）
    if (req.level === 'input' && !sameInput(parked.input, req.input)) return { decision: 'deny' };
    return reply;
  }
  await a?.suspend?.(req);
  return null;
}

/**
 * 可以改內容的卡按了「建立」「儲存」之後存（經 Main）：Main 擋下來（UserError）就帶著使用者改好的內容和原因，
 * 同一張卡再跳一次（回 null，這次回答又暫停；Mastra 的 suspend 可以在接回的那次執行裡再呼叫）。其他的錯照樣丟出去
 */
export async function saveFromCard<T>(
  ctx: unknown,
  req: CardRequest,
  save: () => Promise<T>,
): Promise<{ value: T } | null> {
  try {
    return { value: await save() };
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    await (ctx as AgentCtx)?.agent?.suspend?.({ ...req, problem: e.message });
    return null;
  }
}

export const toolCallIdOf = (ctx: unknown) => String((ctx as AgentCtx)?.agent?.toolCallId ?? '');
