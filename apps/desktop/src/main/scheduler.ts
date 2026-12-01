// 任務的計時（07 §5.1、§5.5、§5.6、§5.9；09 §9、§19）：Main 計時、發系統通知、時間到請人執行「讓助理做事」
// - 只對最近的一筆設計時器，最多等 1 分鐘再重算（setTimeout 有 24.8 天上限，也跟得上系統改時間）
// - 啟動時已經過了的：單次提醒標錯過（App 沒開）；重複的提醒跳過、記一筆錯過；讓助理做事**只補做最近錯過的一次**（09 §19 決定 ④）
// - 之後到點的（包括電腦睡眠中到點、醒來才發現）：照常通知或執行（決定 ②）
// - 暫停通知：到點的提醒照樣算到過，先不發；恢復時一次發出（提案-懸浮球 §5）。讓助理做事照樣執行
// - 重複的到點了就算下一次
import { dueAt, isReminder, type Task } from '@projecta/shared';
import type { TaskStore } from './store/tasks.js';

export const MAX_WAIT = 60_000;
export const PAUSE_MS = 60 * 60_000;

export interface SchedulerDeps {
  /** 提醒到點：發通知 */
  notify: (tasks: Task[]) => void;
  /** 讓助理做事到點（makeup：錯過了、補做的那一次）：交給任務的執行（09 §19 步驟 3），排隊一次一個 */
  run?: (task: Task, o: { makeup: boolean }) => void;
  /** 任務清單有變動（通知畫面） */
  onChanged: () => void;
  now?: () => number;
}

export class TaskScheduler {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;
  private pausedUntil = 0;
  private held: Task[] = [];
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
    const missed = over.filter(isReminder);
    this.store.setStatus(
      missed.map((t) => t.id),
      'missed',
    );
    for (const t of over) {
      if (isReminder(t)) continue;
      if (t.action.kind === 'run') {
        if (t.trigger.kind === 'once') this.store.setStatus([t.id], 'notified');
        else this.store.advance(t.id);
        this.d.run?.(t, { makeup: true });
      } else {
        // 重複的提醒：錯過的不補發，記一筆、跳到下一次
        this.store.addRun(t.id, { at: iso, status: 'missed' });
        this.store.advance(t.id);
      }
    }
    if (over.length) this.d.onChanged();
    this.arm();
    return missed;
  }

  /** 新增、修改、取消任務後，或電腦醒來時：重算 */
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
    if (held.length) this.d.notify(held);
  }

  /** 結束 App 時：暫停中到點、還沒發通知的單次提醒改成「錯過」，下次開啟時會列出來（不然就漏掉了） */
  holdToMissed(): void {
    this.store.setStatus(
      this.held.filter(isReminder).map((t) => t.id),
      'missed',
    );
    this.held = [];
  }

  private tick(): void {
    const now = this.now();
    const iso = new Date(now).toISOString();
    const due = this.store.pending().filter((t) => new Date(dueAt(t)!).getTime() <= now);
    if (due.length) {
      const remind: Task[] = [];
      for (const t of due) {
        if (t.trigger.kind === 'once') this.store.setStatus([t.id], 'notified');
        else this.store.advance(t.id);
        if (t.action.kind === 'run') this.d.run?.(t, { makeup: false });
        else {
          if (t.trigger.kind !== 'once') this.store.addRun(t.id, { at: iso, status: 'done' });
          remind.push(t);
        }
      }
      if (remind.length) {
        if (this.paused) this.held.push(...remind);
        else this.d.notify(remind);
      }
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
