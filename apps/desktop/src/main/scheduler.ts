// 任務的計時（07 §5.1、§5.5、§5.6；09 §9）：Main 計時、發系統通知
// - 只對最近的一筆設計時器，最多等 1 分鐘再重算（setTimeout 有 24.8 天上限，也跟得上系統改時間）
// - 啟動時已經過了的：錯過（App 沒開）；之後到點的（包括電腦睡眠中到點、醒來才發現）：照常通知（決定 ②）
// - 暫停通知：到點的照樣標「已提醒」，先不發；恢復時一次發出（提案-懸浮球 §5）
import type { Task } from '@projecta/shared';
import type { TaskStore } from './store/tasks.js';

export const MAX_WAIT = 60_000;
export const PAUSE_MS = 60 * 60_000;

export interface SchedulerDeps {
  /** 到點：發通知 */
  notify: (tasks: Task[]) => void;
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

  /** App 啟動時：已經過了的標成錯過並回傳（發一則「你有 N 個錯過的提醒」）；其他的開始計時 */
  start(): Task[] {
    const now = this.now();
    const missed = this.store.pending().filter((t) => new Date(t.trigger.at).getTime() <= now);
    this.store.setStatus(
      missed.map((t) => t.id),
      'missed',
    );
    if (missed.length) this.d.onChanged();
    this.arm();
    return missed;
  }

  /** 新增、取消任務後，或電腦醒來時：重算 */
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

  /** 結束 App 時：暫停中到點、還沒發通知的改成「錯過」，下次開啟時會列出來（不然就漏掉了） */
  holdToMissed(): void {
    this.store.setStatus(
      this.held.map((t) => t.id),
      'missed',
    );
    this.held = [];
  }

  private tick(): void {
    const now = this.now();
    const due = this.store.pending().filter((t) => new Date(t.trigger.at).getTime() <= now);
    if (due.length) {
      this.store.setStatus(
        due.map((t) => t.id),
        'notified',
      );
      if (this.paused) this.held.push(...due);
      else this.d.notify(due);
      this.d.onChanged();
    }
    this.arm();
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const next = this.store.pending()[0];
    if (!next) return;
    const wait = Math.max(0, Math.min(new Date(next.trigger.at).getTime() - this.now(), MAX_WAIT));
    this.timer = setTimeout(() => this.tick(), wait);
  }
}
