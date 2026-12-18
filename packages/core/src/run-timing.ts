// 回答的時間和結果（2026-12-02 第一版收尾）：照送給畫面的事件記，回答結束時寫進那則回答的 metadata（重開 App 後還在）。
// 暫停等確認時，記到一半的狀態存進對話的 metadata；App 重開、Agent 重新啟動後接回時從那裡接著記（09 §21）
import type { AnswerTiming, ApprovalDecision, ChatEventBody } from '@projecta/shared';
import type { HiddenTool } from './thread-view.js';

/** 記到一半的狀態（可以存進資料庫：只有數字和字串） */
export interface TimingState {
  /** 這個回答第一段開始的時間：收尾時只讀這之後的訊息（Mastra 的 dateRange，技術驗證 41）；接回、App 重開後接回都用同一個 */
  startedAt?: number;
  /**
   * 每段思考（UI-21、2026-12-14）：照順序；ms 是已經想完的毫秒數，from 是還在想的這一截的開始時間。
   * 一段思考到出現回答文字、工具呼叫、開始整理之前的對話為止（跟畫面上一行「已思考」的分法一樣）
   */
  thinks?: { ms: number; from?: number }[];
  /** 整理失敗（那一行會拿掉，前後的思考在畫面上接成一段）：下一次思考接回上一段 */
  rejoin?: boolean;
  steps: Record<string, { from: number; to?: number; decided?: ApprovalDecision; stopped?: boolean; file?: string }>;
  /**
   * 這次提問讀過外部內容（MCP 工具的結果或錯誤，UI-27）：之後需確認的每次都問。跟著暫停的狀態存，
   * Agent 重新啟動、App 重開後還原確認卡照樣算（全面檢查 01-3）
   */
  external?: true;
  /**
   * Mastra 不存的工具（長期記憶）：整個回答的，收尾時記在最後一則回答上，開啟對話時放回去。
   * 跟著暫停的狀態存：要先問的那一步，呼叫在暫停前那一段、結果在接回那一段
   */
  hidden?: HiddenTool[];
}

export class RunTiming {
  readonly state: TimingState;

  constructor(saved?: TimingState) {
    this.state = saved
      ? {
          ...saved,
          steps: { ...saved.steps },
          ...(saved.thinks ? { thinks: saved.thinks.map((x) => ({ ...x })) } : {}),
          ...(saved.hidden ? { hidden: saved.hidden.map((x) => ({ ...x })) } : {}),
        }
      : { steps: {} };
  }

  /** 看一個送給畫面的事件 */
  see(e: ChatEventBody, now = Date.now()): void {
    const s = this.state;
    const thinks = (s.thinks ??= []);
    const last = thinks.at(-1);
    /** 這段思考想完了 */
    const close = () => {
      if (last?.from !== undefined) {
        last.ms += now - last.from;
        delete last.from;
      }
    };
    switch (e.type) {
      case 'reasoning':
        if (last?.from !== undefined) break;
        if (last && s.rejoin) last.from = now;
        else thinks.push({ ms: 0, from: now });
        s.rejoin = false;
        break;
      case 'text':
        close();
        s.rejoin = false;
        break;
      case 'toolCall':
        close();
        s.rejoin = false;
        // 接回時 Mastra 可能再送一次同一個工具呼叫：開始時間用第一次的
        s.steps[e.toolCallId] ??= { from: now };
        break;
      case 'organize':
        if (e.phase === 'start') close();
        if (e.phase === 'failed') s.rejoin = true;
        break;
      case 'toolResult': {
        const st = s.steps[e.toolCallId];
        if (!st) break;
        st.to = now;
        const r = e.result as { stopped?: boolean } | null;
        if (r && typeof r === 'object' && r.stopped) st.stopped = true;
        if (e.file) st.file = e.file;
        break;
      }
      case 'userResponded': {
        const st = s.steps[e.toolCallId];
        if (st && e.decision) st.decided = e.decision;
        break;
      }
    }
  }

  /**
   * Mastra 不存的一步（工具只有工作記憶、沒有文字：整步連思考一起拿掉）：這一步開的思考不算，
   * 秒數清單才跟開啟對話時的思考一段對一段。from：這一步開始時有幾段
   */
  dropThinksFrom(from: number): void {
    this.state.thinks?.splice(from);
    this.state.rejoin = false;
  }

  /** 回答結束：還在想的那段算到現在；還沒有結果的步驟算被停止。reason：回答沒有正常結束的原因（步數上限、被模型切掉） */
  result(reason?: AnswerTiming['reason'], now = Date.now()): AnswerTiming {
    const s = this.state;
    const out: AnswerTiming = {};
    if (s.thinks?.length)
      out.thinkSecs = s.thinks.map((x) =>
        Math.max(1, Math.round((x.ms + (x.from !== undefined ? now - x.from : 0)) / 1000)),
      );
    if (reason) out.reason = reason;
    const steps: NonNullable<AnswerTiming['steps']> = {};
    for (const [id, st] of Object.entries(s.steps))
      steps[id] = {
        ...(st.to ? { sec: (st.to - st.from) / 1000 } : {}),
        ...(st.decided ? { decided: st.decided } : {}),
        ...(st.stopped || !st.to ? { stopped: true } : {}),
        ...(st.file ? { file: st.file } : {}),
      };
    if (Object.keys(steps).length) out.steps = steps;
    return out;
  }
}
