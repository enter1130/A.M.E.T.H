// 執行前的確認（docs/07 §3.2、04 §5、09 §21）：用 Mastra 原生的 suspend / resumeStream（取代 09 §7 決定 ③ 自己等 Promise 的做法）
// 要不要問由這裡決定：安全不問；需確認的看這個對話按過「一律允許」、任務的預先允許；危險每次都問。
// 要問就 suspend（Mastra 把狀態存進資料庫，App 重開也接得回來）；接回時 Mastra 再執行一次工具，這裡回使用者的回覆。
// 同一個工具可能問兩次（先確認、執行時登入過期再要求驗證身分，技術驗證 40）：接回時的回覆是哪一張卡的，看 Mastra 存的 suspendPayload
import type { ChatEventBody } from '@projecta/shared';
import type { Confirm, Decision, LoginTarget, Reply } from '@projecta/tools';

/** 暫停時存下來給確認卡的（Mastra 的 suspendPayload） */
export interface ConfirmPayload {
  toolName: string;
  args: unknown;
  level: 'confirm' | 'danger' | 'login';
  reason: string;
  /** level 是 login：要重新驗證身分的 MCP 伺服器 */
  login?: LoginTarget;
}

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
      const parkedLogin = (a?.suspendPayload as Partial<ConfirmPayload> | undefined)?.level === 'login';
      // 接回的是「驗證身分」的卡：執行前的確認那時已經過了（不然不會執行到登入過期），停止照停止
      if (resumed && parkedLogin && req.level !== 'login')
        return { decision: resumed.decision === 'stopped' ? 'stopped' : 'allow' };
      // 回覆只給同一種卡（確認的回覆不能當成驗證身分的，反過來也一樣）
      const reply = resumed && parkedLogin === (req.level === 'login') ? resumed : null;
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
          out({ type: 'userResponded', toolCallId, kind: 'approval', decision });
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
