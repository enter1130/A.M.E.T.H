// Agent 狀態 → 球的動畫（提案-懸浮球 §4）：看的是所有回答（任何一個在進行就是工作中）
// 排隊、思考、工具 → 工作中；等待確認 / 輸入 → 等待確認（優先）；
// 全部結束時：完成（含步數上限）播「完成」、錯誤播「失敗」，播完一輪回待機；已停止直接待機
import type { ChatEvent } from '@projecta/shared';

export type Mood = 'idle' | 'work' | 'confirm';
/** 播完一輪就回待機的動畫和長度（animations.html：完成 2.4 秒、失敗 3.2 秒） */
export const ONCE = { done: 2_400, error: 3_200 } as const;

export class AgentMood {
  private readonly runs = new Map<string, 'work' | 'confirm'>();

  /** 收到事件；全部回答都結束時回傳要播一輪的動畫 */
  onEvent(e: ChatEvent): 'done' | 'error' | null {
    if (e.type === 'start') this.runs.set(e.runId, 'work');
    if (e.type === 'state' && this.runs.has(e.runId))
      this.runs.set(e.runId, e.state === 'awaitingApproval' || e.state === 'awaitingInput' ? 'confirm' : 'work');
    if (e.type === 'finish') {
      this.runs.delete(e.runId);
      if (this.runs.size) return null;
      if (e.reason === 'error') return 'error';
      if (e.reason === 'complete' || e.reason === 'stepLimit') return 'done';
    }
    return null;
  }

  get mood(): Mood {
    const all = [...this.runs.values()];
    if (all.includes('confirm')) return 'confirm';
    return all.length ? 'work' : 'idle';
  }

  /** Agent 重新啟動：進行中的回答由 Main 收尾，這裡先清掉 */
  reset(): void {
    this.runs.clear();
  }
}
