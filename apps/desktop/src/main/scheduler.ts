// 任務的計時（07 §5.1、§5.5、§5.6、§5.9；09 §9、§19）：Main 計時、發系統通知、時間到請人執行「讓助理做事」
// - 只對最近的一筆設計時器，最多等 1 分鐘再重算（setTimeout 有 24.8 天上限，也跟得上系統改時間）
// - 啟動時已經過了的：提醒不補發，記一筆「錯過」（單次的標成錯過了、等使用者按「知道了」，重複的跳到下一次）；
//   讓助理做事**只補做最近錯過的一次**（09 §19 決定 ④），而且那一次要在 24 小時內；更早的照提醒記成錯過、不補做
//   （全面檢查 08A-9：休假兩週後開機，過時的事馬上照事先允許做掉）
// - 之後到點的（包括電腦睡眠中到點、醒來才發現）：照常通知或執行（決定 ②）
// - 提醒到點交給通知（notes.ts）：暫停通知也在那裡管，真的發出去才記一筆「提醒過了」。讓助理做事暫停中照樣執行
// - 到點了：單次的變成已結束（設定頁「已結束」那一組，留 30 天），重複的算下一次
import { dueAt, nextRun, type Task } from '@projecta/shared';
import type { TaskStore } from './store/tasks.js';

export const MAX_WAIT = 60_000;
/** 錯過的讓助理做事，最近的那一次在這段時間內才補做（全面檢查 08A-9） */
export const MAKEUP_WITHIN = 24 * 60 * 60 * 1000;

/** 錯過的最近一次（毫秒）：單次就是那個時間；重複的從第一次錯過的往後算到現在為止的最後一次 */
function lastMissed(t: Task, first: number, now: number): number {
  let at = first;
  for (let n = nextRun(t.trigger, new Date(at)); n && n.getTime() <= now; n = nextRun(t.trigger, n)) at = n.getTime();
  return at;
}

/** 到點的提醒：哪一個、什麼時候到點、提醒內容 */
export interface Due {
  task: Task;
  at: string;
  text: string;
}

interface SchedulerDeps {
  /** 提醒到點：發通知（text 是提醒內容，通知上顯示的字）；發出去時由通知那邊記「提醒過了」 */
  notify: (due: Due[]) => void;
  /** 讓助理做事到點（makeup：錯過了、補做的那一次）：交給任務的執行（09 §19 步驟 3），排隊、一次開始一個 */
  run?: (task: Task, o: { makeup: boolean }) => void;
  /** 任務清單有變動（通知畫面） */
  onChanged: () => void;
  now?: () => number;
}

export class TaskScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly now: () => number;
  /** start() 之前不重算：App 關著時到點的要由 start() 列成錯過，不能被先改的任務、電腦醒來當成剛到點（全面檢查 02-13） */
  private started = false;

  constructor(
    private readonly store: TaskStore,
    private readonly d: SchedulerDeps,
  ) {
    this.now = d.now ?? Date.now;
  }

  /**
   * App 啟動時：已經過了的處理掉，回傳錯過的（單次、重複的都算，發一則「錯過的任務：N 個」）；其他的開始計時。
   * 讓助理做事的不管錯過幾次，只補做最近的一次；最近的一次超過 24 小時就跟提醒一樣算錯過（全面檢查 08A-9）
   */
  start(): Task[] {
    this.started = true;
    const now = this.now();
    const iso = new Date(now).toISOString();
    const over = this.store.pending().filter((t) => new Date(dueAt(t)!).getTime() <= now);
    const missed: Task[] = [];
    for (const t of over) {
      const once = t.trigger.kind === 'once';
      if (t.action.kind === 'run' && now - lastMissed(t, new Date(dueAt(t)!).getTime(), now) <= MAKEUP_WITHIN) {
        this.passed(t);
        this.d.run?.(t, { makeup: true });
      } else {
        // 提醒、太久以前的讓助理做事：錯過的不補發、不補做，記一筆
        this.store.addRun(t.id, { at: iso, status: 'missed' });
        // 單次的變成「錯過」（紅點、知道了）；重複的照樣排下一次。兩種都算進那一則通知（全面檢查 08A-19：原本重複的不通知）
        if (once) this.store.setStatus([t.id], 'missed');
        else this.store.advance(t.id);
        missed.push(t);
      }
    }
    if (over.length) this.d.onChanged();
    this.arm();
    return missed;
  }

  /** 到點了：單次的結束，重複的算下一次 */
  private passed(t: Task): void {
    if (t.trigger.kind === 'once') this.store.setStatus([t.id], 'ended');
    else this.store.advance(t.id);
  }

  /** 新增、修改、刪除任務後，或電腦醒來時：重算（start() 之前不算，由 start() 一起處理） */
  reschedule(): void {
    if (this.started) this.tick();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private tick(): void {
    const now = this.now();
    const iso = new Date(now).toISOString();
    const due = this.store.pending().filter((t) => new Date(dueAt(t)!).getTime() <= now);
    if (due.length) {
      const remind: Due[] = [];
      for (const t of due) {
        this.passed(t);
        if (t.action.kind === 'run') this.d.run?.(t, { makeup: false });
        else remind.push({ task: t, at: iso, text: t.action.text });
      }
      if (remind.length) this.d.notify(remind);
      this.d.onChanged();
    }
    this.arm();
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const next = this.store.pending()[0];
    if (!next) return;
    const wait = Math.max(0, Math.min(new Date(dueAt(next)!).getTime() - this.now(), MAX_WAIT));
    this.timer = setTimeout(() => this.tick(), wait);
  }
}
