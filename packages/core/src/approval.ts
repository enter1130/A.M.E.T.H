// 執行前的確認（docs/07 §3.2、04 §5、09 §7 決定 ③）：在我們自己的工具裡等使用者回覆，不用 Mastra 的 requireApproval
// 三種等級：安全（不問）、需確認（可以「一律允許」，只在這個對話有效）、危險（每次都問，不接受「一律允許」）
import type { ChatEventBody } from '@projecta/shared';

export type ToolLevel = 'safe' | 'confirm' | 'danger';
export type Decision = 'allow' | 'allowAlways' | 'deny';
/** 等待的結果：使用者的決定，或「已停止」（等的時候按了停止、Agent 要結束） */
export type GateResult = Decision | 'stopped';

export interface AskArgs {
  threadId: string;
  toolCallId: string;
  toolName: string;
  args: unknown;
  level: ToolLevel;
  /** 確認卡的標題，例如「搬移 4 個項目」 */
  reason: string;
  /** 這次回答預先允許的工具（任務執行，09 §19 決定 ③）：只對需確認等級的有用 */
  allow?: readonly string[];
  signal: AbortSignal;
  /** 送出事件（這次回答的） */
  out: (body: ChatEventBody) => void;
}

interface Waiting {
  level: ToolLevel;
  threadId: string;
  toolName: string;
  out: (body: ChatEventBody) => void;
  resolve: (r: GateResult) => void;
}

export class ApprovalGate {
  /** 這個對話按過「一律允許」的工具（Agent 重新啟動就清掉，等於重新詢問） */
  private readonly always = new Map<string, Set<string>>();
  private readonly waiting = new Map<string, Waiting>();

  async ask(a: AskArgs): Promise<GateResult> {
    if (a.level === 'safe') return 'allow';
    if (a.signal.aborted) return 'stopped';
    if (a.level === 'confirm' && this.always.get(a.threadId)?.has(a.toolName)) return 'allow';
    if (a.level === 'confirm' && a.allow?.includes(a.toolName)) return 'allow';
    return new Promise<GateResult>((resolve) => {
      const onAbort = () => {
        // 等的時候按停止：不送「使用者已回覆」，直接由回答收尾（04 §7）
        this.waiting.delete(a.toolCallId);
        resolve('stopped');
      };
      a.signal.addEventListener('abort', onAbort, { once: true });
      this.waiting.set(a.toolCallId, {
        level: a.level,
        threadId: a.threadId,
        toolName: a.toolName,
        out: a.out,
        resolve: (r) => {
          a.signal.removeEventListener('abort', onAbort);
          resolve(r);
        },
      });
      a.out({ type: 'state', state: 'awaitingApproval' });
      a.out({
        type: 'approvalRequired',
        toolCallId: a.toolCallId,
        toolName: a.toolName,
        args: a.args,
        reason: a.reason,
      });
    });
  }

  /** chat.respondApproval：使用者回覆了。危險等級不接受「一律允許」（當成只允許這一次） */
  respond(toolCallId: string, decision: Decision): boolean {
    const w = this.waiting.get(toolCallId);
    if (!w || !['allow', 'allowAlways', 'deny'].includes(decision)) return false;
    this.waiting.delete(toolCallId);
    const d: Decision = w.level === 'danger' && decision === 'allowAlways' ? 'allow' : decision;
    if (d === 'allowAlways') {
      const set = this.always.get(w.threadId) ?? new Set<string>();
      set.add(w.toolName);
      this.always.set(w.threadId, set);
    }
    w.out({ type: 'userResponded', toolCallId, kind: 'approval', decision: d });
    if (d !== 'deny') w.out({ type: 'state', state: 'usingTool' });
    w.resolve(d);
    return true;
  }

  /** 刪除對話時清掉那個對話的「一律允許」 */
  forgetThread(threadId: string): void {
    this.always.delete(threadId);
  }
}
