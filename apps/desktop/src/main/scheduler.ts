// 任務的計時（07 §5.1、§5.5、§5.6、§5.9；09 §9、§19）：Main 計時、發系統通知、時間到請人執行「讓助理做事」
// - 只對最近的一筆設計時器，最多等 1 分鐘再重算（setTimeout 有 24.8 天上限，也跟得上系統改時間）
// - 啟動時已經過了的：提醒不補發，記一筆「錯過」（單次的標成錯過了、等使用者按「知道了」，重複的跳到下一次）；
//   讓助理做事**只補做最近錯過的一次**（09 §19 決定 ④）
// - 之後到點的（包括電腦睡眠中到點、醒來才發現）：照常通知或執行（決定 ②）
// - 暫停通知：到點的提醒照樣算到過，先不發；恢復時一次發出（提案-懸浮球 §5）。讓助理做事照樣執行
// - 提醒：通知真的發出去才記一筆「完成」；暫停通知期間到點、還沒發就結束 App 的記「錯過」
// - 到點了：單次的變成已結束（設定頁「已結束」那一組，留 30 天），重複的算下一次
import { dueAt, type Task } from '@projecta/shared';
import type { TaskStore } from './store/tasks.js';

export const MAX_WAIT = 60_000;
export const PAUSE_MS = 60 * 60_000;

/** 到點的提醒：哪一個、什麼時候到點、提醒內容 */
interface Due {
  task: Task;
  at: string;
  text: string;
}

interface SchedulerDeps {
  /** 提醒到點：發通知（text 是提醒內容，通知上顯示的字） */
  notify: (due: Due[]) => void;
  /** 讓助理做事到點（makeup：錯過了、補做的那一次）：交給任務的執行（09 §19 步驟 3），排隊、一次開始一個 */
  run?: (task: Task, o: { makeup: boolean }) => void;
  /** 任務清單有變動（通知畫面） */
  onChanged: () => void;
  now?: () => number;
}

export class TaskScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private pausedUntil = 0;
  /** 暫停通知期間到點、還沒發的提醒（at：到點的時間） */
  private held: Due[] = [];
  private readonly now: () => number;

  constructor(
    private readonly store: TaskStore,
    private readonly d: SchedulerDeps,
  ) {
    this.now = d.now ?? Date.now;
  }

  /**
   * App 啟動時：已經過了的處理掉，回傳錯過的單次提醒（發一則「你有 N 個錯過的提醒」）；其他的開始計時。
   * 讓助理做事的不管錯過幾次，只補做最近的一次
   */
  start(): Task[] {
    const now = this.now();
    const iso = new Date(now).toISOString();
    const over = this.store.pending().filter((t) => new Date(dueAt(t)!).getTime() <= now);
    const missed: Task[] = [];
    for (const t of over) {
      const once = t.trigger.kind === 'once';
      if (t.action.kind === 'run') {
        this.passed(t);
        this.d.run?.(t, { makeup: true });
      } else {
        // 提醒：錯過的不補發，記一筆
        this.store.addRun(t.id, { at: iso, status: 'missed' });
        if (once) {
          this.store.setStatus([t.id], 'missed');
          missed.push(t);
        } else this.store.advance(t.id);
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

  /** 新增、修改、刪除任務後，或電腦醒來時：重算 */
  reschedule(): void {
    this.tick();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.timer = this.pauseTimer = null;
  }

  get paused(): boolean {
    return this.pausedUntil > this.now();
  }

  /** 暫停剩幾分鐘（系統匣「恢復通知（剩 N 分）」） */
  pauseLeftMinutes(): number {
    return Math.max(0, Math.ceil((this.pausedUntil - this.now()) / 60_000));
  }

  pause(ms = PAUSE_MS): void {
    this.pausedUntil = this.now() + ms;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.pauseTimer = setTimeout(() => this.resume(), ms);
  }

  /** 恢復通知：暫停期間到點的一次發出 */
  resume(): void {
    this.pausedUntil = 0;
    if (this.pauseTimer) clearTimeout(this.pauseTimer);
    this.pauseTimer = null;
    const held = this.held;
    this.held = [];
    this.deliver(held);
  }

  /** 發提醒的通知，這時才記一筆「完成」 */
  private deliver(due: Due[]): void {
    if (!due.length) return;
    for (const { task, at } of due) this.store.addRun(task.id, { at, status: 'done' });
    this.d.notify(due);
  }

  /** 結束 App 時：暫停中到點、還沒發通知的提醒算「錯過」（不然就漏掉了）：記一筆，單次的下次開啟時會列在錯過的 */
  holdToMissed(): void {
    const held = this.held;
    this.held = [];
    for (const { task, at } of held) this.store.addRun(task.id, { at, status: 'missed' });
    this.store.setStatus(
      held.filter((x) => x.task.trigger.kind === 'once').map((x) => x.task.id),
      'missed',
    );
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
      if (this.paused) this.held.push(...remind);
      else this.deliver(remind);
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
