// 回答的時間和結果（2026-12-02 第一版收尾）：照送給畫面的事件記，回答結束時寫進那則回答的 metadata（重開 App 後還在）。
// 暫停等確認時，記到一半的狀態存進對話的 metadata；App 重開、Agent 重新啟動後接回時從那裡接著記（09 §21）
import type { AnswerTiming, ChatEventBody } from '@projecta/shared';

/** 記到一半的狀態（可以存進資料庫：只有數字和字串） */
export interface TimingState {
  /** 這個回答第一段開始的時間：收尾時只讀這之後的訊息（Mastra 的 dateRange，技術驗證 41）；接回、App 重開後接回都用同一個 */
  startedAt?: number;
  thinkFrom?: number;
  thinkTo?: number;
  /** 整理之前的對話（UI-16）：正在整理的開始時間、整理完成的合計毫秒（失敗的不算） */
  organizeFrom?: number;
  organizeMs?: number;
  steps: Record<string, { from: number; to?: number; decided?: 'allow' | 'allowAlways' | 'deny'; stopped?: boolean }>;
}

export class RunTiming {
  readonly state: TimingState;

  constructor(saved?: TimingState) {
    this.state = saved ? { ...saved, steps: { ...saved.steps } } : { steps: {} };
  }

  /** 看一個送給畫面的事件 */
  see(e: ChatEventBody, now = Date.now()): void {
    const s = this.state;
    switch (e.type) {
      case 'reasoning':
        s.thinkFrom ??= now;
        break;
      case 'text':
        if (s.thinkFrom && !s.thinkTo) s.thinkTo = now;
        break;
      case 'toolCall':
        // 接回時 Mastra 可能再送一次同一個工具呼叫：開始時間用第一次的
        s.steps[e.toolCallId] ??= { from: now };
        break;
      case 'toolResult': {
        const st = s.steps[e.toolCallId];
        if (!st) break;
        st.to = now;
        const r = e.result as { stopped?: boolean } | null;
        if (r && typeof r === 'object' && r.stopped) st.stopped = true;
        break;
      }
      case 'userResponded': {
        const st = s.steps[e.toolCallId];
        if (st && e.decision) st.decided = e.decision;
        break;
      }
      case 'organize':
        if (e.phase === 'start') s.organizeFrom ??= now;
        else if (s.organizeFrom !== undefined) {
          if (e.phase === 'end') s.organizeMs = (s.organizeMs ?? 0) + (now - s.organizeFrom);
          delete s.organizeFrom;
        }
        break;
    }
  }

  /** 回答結束：還沒結束的思考算到現在；還沒有結果的步驟算被停止。reason：回答沒有正常結束的原因（步數上限、被模型切掉） */
  result(reason?: AnswerTiming['reason'], now = Date.now()): AnswerTiming {
    const s = this.state;
    const out: AnswerTiming = {};
    if (s.thinkFrom) out.thinkSec = Math.max(1, Math.round(((s.thinkTo ?? now) - s.thinkFrom) / 1000));
    if (reason) out.reason = reason;
    if (s.organizeMs !== undefined) out.organizeSec = Math.max(1, Math.round(s.organizeMs / 1000));
    const steps: NonNullable<AnswerTiming['steps']> = {};
    for (const [id, st] of Object.entries(s.steps))
      steps[id] = {
        ...(st.to ? { sec: (st.to - st.from) / 1000 } : {}),
        ...(st.decided ? { decided: st.decided } : {}),
        ...(st.stopped || !st.to ? { stopped: true } : {}),
      };
    if (Object.keys(steps).length) out.steps = steps;
    return out;
  }
}
