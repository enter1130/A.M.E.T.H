// 執行前的確認（docs/07 §3.2、04 §5、09 §21）：用 Mastra 原生的 suspend / resumeStream（取代 09 §7 決定 ③ 自己等 Promise 的做法）
// 要不要問由這裡決定：安全不問；需確認的看這個對話按過「一律允許」、任務的預先允許；危險每次都問。
// 要問就 suspend（Mastra 把狀態存進資料庫，App 重開也接得回來）；接回時 Mastra 再執行一次工具，這裡回使用者的回覆。
// 同一個工具可能問兩次（先確認、執行時登入過期再要求驗證身分（技術驗證 40）、或 MCP 伺服器要你填資料（技術驗證 45））：
// 接回時的回覆是哪一張卡的，看 Mastra 存的 suspendPayload
import type { ApprovalInput, ApprovalLevel, ApprovalLogin, ChatEventBody } from '@projecta/shared';
import type { Confirm, Decision, Reply } from '@projecta/tools';

/** 暫停時存下來給確認卡的（Mastra 的 suspendPayload） */
export interface ConfirmPayload {
  toolName: string;
  args: unknown;
  level: ApprovalLevel;
  reason: string;
  /** level 是 login：要重新驗證身分的 MCP 伺服器 */
  login?: ApprovalLogin;
  /** level 是 input：MCP 伺服器要填的資料 */
  input?: ApprovalInput;
  /** 工具自己要的（ConfirmRequest.keep） */
  keep?: unknown;
}

/**
 * 確認卡要顯示的（事件「需要確認」、App 重開後找回來的暫停回答共用）：從 Mastra 存的 suspendPayload 取，
 * 沒有的用 Mastra 工具呼叫本身的名稱和參數。沒寫等級的（不是我們的 suspend）當成危險：每次都問、沒有「一律允許」
 */
export function approvalCard(
  payload: unknown,
  call: { toolName?: unknown; args?: unknown },
): {
  toolName: string;
  args: unknown;
  reason: string;
  level: ApprovalLevel;
  login?: ApprovalLogin;
  input?: ApprovalInput;
} {
  const p = (payload ?? {}) as Partial<ConfirmPayload>;
  return {
    toolName: String(p.toolName ?? call.toolName ?? ''),
    args: p.args ?? call.args ?? {},
    reason: String(p.reason ?? ''),
    level: p.level ?? 'danger',
    // MCP 登入過期要重新驗證身分（技術驗證 40、UI-14）
    ...(p.login ? { login: p.login } : {}),
    // MCP 伺服器要你填資料（技術驗證 45）
    ...(p.input ? { input: p.input } : {}),
  };
}

/** 卡的種類：執行前的確認（需確認、危險）、驗證身分、填資料。回覆只給同一種卡 */
const cardOf = (level?: ApprovalLevel | 'safe') =>
  level === 'login' || level === 'input' ? level : level ? 'tool' : undefined;
/** 同一題：伺服器、說明、欄位都一樣 */
const sameInput = (a?: ApprovalInput, b?: ApprovalInput) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);

const DECISIONS: readonly Decision[] = ['allow', 'allowAlways', 'deny', 'stopped'];

/** 接回時帶回來的（Mastra 的 resumeData）：不是我們的格式就不算回覆 */
export function asReply(v: unknown): Reply | null {
  const r = v as Reply | null;
  return r && typeof r === 'object' && DECISIONS.includes(r.decision) ? r : null;
}

type AgentCtx = {
  agent?: { resumeData?: unknown; suspendPayload?: unknown; suspend?: (payload: unknown) => Promise<unknown> };
};

export class Confirmations {
  /** 這個對話按過「一律允許」的工具（Agent 重新啟動就清掉，等於重新詢問） */
  private readonly always = new Map<string, Set<string>>();

  /**
   * 這次回答的 confirm：對話、任務預先允許的工具（只對需確認等級有用，09 §19 決定 ③）。
   * out：接回時送「使用者已回覆」（實際的決定：危險等級的「一律允許」是「允許」；停止不送，04 §7）
   */
  for(threadId: string, allow: readonly string[] = [], out: (body: ChatEventBody) => void = () => {}): Confirm {
    return async (ctx, req) => {
      if (req.level === 'safe') return { decision: 'allow' };
      if (req.level === 'confirm' && (this.always.get(threadId)?.has(req.toolName) || allow.includes(req.toolName)))
        return { decision: 'allow' };
      const a = (ctx as AgentCtx)?.agent;
      const resumed = asReply(a?.resumeData);
      const parked = a?.suspendPayload as Partial<ConfirmPayload> | undefined;
      // 暫停時沒有存卡的種類（不是我們的 suspend，或卡片資訊加上之前存的暫停）：當成執行前的確認
      const parkedCard = resumed ? (cardOf(parked?.level) ?? 'tool') : undefined;
      const card = cardOf(req.level);
      // 接回的是「驗證身分」或「填資料」的卡：執行前的確認那時已經過了（不然不會執行到那裡），停止照停止
      if (parkedCard && parkedCard !== 'tool' && card === 'tool')
        return { decision: resumed!.decision === 'stopped' ? 'stopped' : 'allow' };
      // 填資料：接回後伺服器問的是別題（例如問完第一題接著問第二題）→ 拒絕，不再跳卡（不然兩題會輪流問下去；
      // 前一題的答案不存，技術驗證 45 之二）。停止照停止
      if (parkedCard === 'input' && card === 'input' && !sameInput(parked?.input, req.input))
        return { decision: resumed!.decision === 'stopped' ? 'stopped' : 'deny' };
      // 回覆只給同一種卡（確認的回覆不能當成驗證身分的，反過來也一樣）
      const reply = parkedCard === card ? resumed : null;
      if (reply) {
        // 危險等級不接受「一律允許」（當成只允許這一次）
        const decision: Decision =
          req.level !== 'confirm' && reply.decision === 'allowAlways' ? 'allow' : reply.decision;
        if (decision === 'allowAlways') {
          const set = this.always.get(threadId) ?? new Set<string>();
          set.add(req.toolName);
          this.always.set(threadId, set);
        }
        if (decision !== 'stopped') {
          const toolCallId = String((ctx as { agent?: { toolCallId?: string } })?.agent?.toolCallId ?? '');
          out({ type: 'userResponded', toolCallId, decision });
          if (decision !== 'deny') out({ type: 'state', state: 'usingTool' });
        }
        return { ...reply, decision };
      }
      const payload: ConfirmPayload = {
        toolName: req.toolName,
        args: req.args,
        level: req.level,
        reason: req.reason,
        ...(req.login ? { login: req.login } : {}),
        ...(req.input ? { input: req.input } : {}),
        ...(req.keep !== undefined ? { keep: req.keep } : {}),
      };
      await a?.suspend?.(payload);
      return null;
    };
  }

  /** 刪除對話時清掉那個對話的「一律允許」 */
  forgetThread(threadId: string): void {
    this.always.delete(threadId);
  }
}
