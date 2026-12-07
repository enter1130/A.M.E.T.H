// 任務執行（07 §5.9 ③、09 §19 決定 ②③）：時間到的「讓助理做事」交到這裡
// - 一次只跑一個，其他排隊；每次開一個新對話（標題「名稱（12/1）」、對話記著任務），用任務所屬個人檔案的設定，帶預先允許的工具
// - 等你確認（沒預先允許的操作）：發通知「任務等你確認」，24 小時沒回應就停止並通知
//   24 小時從 Agent 回報的暫停時間（SuspendedRun.suspendedAt）算，不另外記（09 §21 決定 ④）
// - 結束：完成（做完通知可以關）、失敗一律通知；點通知打開那個對話
// - 等的時候 Agent 重新啟動或 App 結束：暫停的狀態存在資料庫裡，接得回來（09 §21）；沒在等確認的那次接不回來，標失敗並通知
import { taskName, type ChatEvent, type SuspendedRun, type Task, type TaskRun } from '@projecta/shared';
import type { Logger } from '@projecta/shared/node';
import type { StartTaskRun } from './handlers.js';
import type { TaskStore } from './store/tasks.js';

/** 等你確認最多等多久 */
export const WAIT_MAX_MS = 24 * 60 * 60_000;

export interface TaskRunnerDeps {
  store: TaskStore;
  /** 送出（handlers 的 tasks.startRun） */
  start: (o: StartTaskRun) => Promise<{ runId: string; threadId: string }>;
  /** 停止（等你確認超過 24 小時） */
  stop: (runId: string) => Promise<unknown>;
  /** 系統通知；點了打開那個對話 */
  notify: (title: string, body: string, open: { profileId: string; threadId?: string }) => void;
  /** 任務的執行紀錄有變動（設定頁） */
  onChanged: () => void;
  /** 暫停中、等使用者確認的回答（Agent 的 chat.suspended） */
  suspended: () => Promise<SuspendedRun[]>;
  log: Logger;
  /** Agent 運作中才送（啟動時補做的，等 Agent 好了再跑） */
  ready: () => boolean;
  now?: () => number;
}

interface Current {
  task: Task;
  at: string;
  makeup: boolean;
  runId: string;
  threadId: string;
  answer: string;
  error: string;
  /** 暫停等你確認中 */
  waiting: boolean;
  timedOut: boolean;
}

/** 讓助理做事的指令：Skill 的欄位先填好的放前面（跟打 / 選 Skill 的提問一樣，10 §8） */
export function taskPrompt(t: Task): string {
  if (t.action.kind !== 'run') return '';
  const values = t.action.skill?.values ?? {};
  const lines = Object.entries(values).map(([k, v]) => `${k}：${v}`);
  // 指定了 Skill、沒寫補充：照 Skill 的做法做（跟打 / 選 Skill 沒寫字一樣，10 §8）
  const prompt = t.action.prompt || (t.action.skill ? '請照指定的 Skill 做' : '');
  return [...lines, prompt].filter(Boolean).join('\n');
}

/** 通知寫回答的第一行：拿掉 Markdown 符號、跳過空行 */
export function firstLine(md: string): string {
  const line = md
    .split('\n')
    .map((l) =>
      l
        .replace(/^\s*(#+|[-*>]|\d+\.)\s*/, '')
        .replace(/[*_`~]/g, '')
        .trim(),
    )
    .find((l) => l);
  return (line ?? '').slice(0, 80);
}

/** 對話標題：「名稱（12/1）」 */
export const runTitle = (t: Task, at: Date): string => `${taskName(t)}（${at.getMonth() + 1}/${at.getDate()}）`;

export class TaskRunner {
  private readonly queue: { task: Task; makeup: boolean }[] = [];
  private cur: Current | null = null;
  private readonly now: () => number;
  /** 等你確認的期限到了要檢查（到期時間從暫停的時間算） */
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  /** App 啟動後第一次 Agent 運作時，先對過上次留下的執行紀錄才開始跑 */
  private recovered = false;

  constructor(private readonly d: TaskRunnerDeps) {
    this.now = d.now ?? Date.now;
  }

  /** 正在跑的（自動測試、設定頁用） */
  get running(): { taskId: string; threadId: string } | null {
    return this.cur ? { taskId: this.cur.task.id, threadId: this.cur.threadId } : null;
  }

  /** 時間到（或補做）：排進去，一次一個 */
  enqueue(task: Task, makeup = false): void {
    if (task.action.kind !== 'run') return;
    // 同一個任務已經在跑或在排：不重複排
    if (this.cur?.task.id === task.id || this.queue.some((q) => q.task.id === task.id)) return;
    this.queue.push({ task, makeup });
    void this.next();
  }

  private async next(): Promise<void> {
    if (this.cur || !this.recovered || !this.d.ready()) return;
    const q = this.queue.shift();
    if (!q) return;
    const task = this.d.store.get(q.task.id) ?? q.task;
    const atDate = new Date(this.now());
    const at = atDate.toISOString();
    const name = taskName(task) + (q.makeup ? '（補做）' : '');
    const c: Current = {
      task,
      at,
      makeup: q.makeup,
      runId: '',
      threadId: '',
      answer: '',
      error: '',
      waiting: false,
      timedOut: false,
    };
    this.cur = c;
    const mk = q.makeup ? { makeup: true } : {};
    try {
      if (task.action.kind !== 'run') throw new Error('不是讓助理做事的任務');
      const r = await this.d.start({
        profileId: task.profileId,
        text: taskPrompt(task),
        ...(task.action.skill ? { skillId: task.action.skill.id } : {}),
        ...(task.allow?.length ? { allow: task.allow } : {}),
        task: { id: task.id, name: taskName(task), at, ...mk, title: runTitle(task, atDate) },
      });
      c.runId = r.runId;
      c.threadId = r.threadId;
      this.d.store.addRun(task.id, { at, threadId: r.threadId, status: 'running', ...mk });
      this.d.log.info('任務開始', mk);
      this.d.onChanged();
    } catch (e) {
      // 開始不了（例如還沒設定 LLM、指定的 Skill 沒有啟用）：記失敗、通知，換下一個
      const msg = String((e as Error)?.message ?? e);
      this.d.store.addRun(task.id, { at, status: 'failed', ...mk });
      this.d.notify(`任務失敗：${name}`, msg, { profileId: task.profileId });
      this.d.log.warn('任務沒辦法開始');
      this.cur = null;
      this.d.onChanged();
      void this.next();
    }
  }

  /** 任務卡在對話裡跑的（09 §19 決定 ⑤）：回答 ID → 哪個任務、哪一次；你就在電腦前，不發完成通知 */
  private readonly cards = new Map<string, { taskId: string; at: string }>();

  /** 任務卡送出了：記一筆執行，之後看事件更新狀態 */
  trackCard(task: Task, runId: string, threadId: string): void {
    const at = new Date(this.now()).toISOString();
    this.cards.set(runId, { taskId: task.id, at });
    this.d.store.addRun(task.id, { at, threadId, status: 'running', card: true });
    this.d.onChanged();
  }

  /** Agent 的事件（index.ts 轉進來）：任務卡的那幾次、正在跑的那一次 */
  onEvent(e: ChatEvent): void {
    const card = this.cards.get(e.runId);
    if (card) {
      const set = (status: TaskRun['status']) => {
        this.d.store.updateRun(card.taskId, card.at, { status });
        this.d.onChanged();
      };
      if (e.type === 'approvalRequired') set('waiting');
      else if (e.type === 'userResponded') set('running');
      else if (e.type === 'finish') {
        set(
          e.reason === 'complete' || e.reason === 'stepLimit' ? 'done' : e.reason === 'stopped' ? 'stopped' : 'failed',
        );
        this.cards.delete(e.runId);
      }
      return;
    }
    const c = this.cur;
    if (!c || !c.runId || e.runId !== c.runId) return;
    const name = taskName(c.task) + (c.makeup ? '（補做）' : '');
    const open = { profileId: c.task.profileId, threadId: c.threadId };
    switch (e.type) {
      case 'text':
        if (c.answer.length < 2_000) c.answer += e.text;
        break;
      case 'error':
        c.error = e.message;
        break;
      case 'approvalRequired':
        // 沒預先允許的操作：暫停等你（決定 ③）
        if (c.waiting) break;
        c.waiting = true;
        this.setStatus(c, 'waiting');
        // MCP 伺服器的登入過期（UI-14 ⑥）：要使用者重新驗證身分，不是預先允許的問題
        if (e.login) this.d.notify(`任務「${name}」暫停了`, `${e.login.server} 需要重新驗證身分，點這裡繼續。`, open);
        else this.d.notify(`任務等你確認：${name}`, '有一個操作沒有預先允許，打開對話確認（24 小時內）', open);
        this.scheduleWait();
        break;
      case 'userResponded':
        c.waiting = false;
        this.scheduleWait();
        this.setStatus(c, 'running');
        break;
      case 'finish': {
        c.waiting = false;
        this.scheduleWait();
        const status: TaskRun['status'] =
          e.reason === 'complete' || e.reason === 'stepLimit' ? 'done' : e.reason === 'stopped' ? 'stopped' : 'failed';
        this.setStatus(c, status);
        if (status === 'done') {
          if (c.task.notify !== false) this.d.notify(`任務完成：${name}`, firstLine(c.answer) || '已完成', open);
        } else if (c.timedOut) this.d.notify(`任務已停止：${name}`, '24 小時沒有回應確認', open);
        else if (status === 'failed') this.d.notify(`任務失敗：${name}`, c.error || '執行時出錯', open);
        this.d.log.info('任務結束', { status });
        this.cur = null;
        this.d.onChanged();
        void this.next();
        break;
      }
    }
  }

  /**
   * Agent 停了（重新啟動、App 結束）：等你確認中的那次存在資料庫裡，Agent 回來會接回（09 §21），照樣等；
   * 其他正在跑的那次接不回來，標失敗並通知；排隊的等 Agent 回來再跑
   */
  agentDown(): void {
    const c = this.cur;
    if (!c || c.waiting) return;
    this.setStatus(c, 'failed');
    this.d.notify(
      `任務失敗：${taskName(c.task)}`,
      '助理重新啟動，這次沒有做完',
      c.threadId ? { profileId: c.task.profileId, threadId: c.threadId } : { profileId: c.task.profileId },
    );
    this.d.log.warn('任務中斷：Agent 停了');
    this.cur = null;
    this.d.onChanged();
  }

  /**
   * App 啟動後 Agent 第一次運作時：上次結束（或當掉、被直接關掉）時還在執行 / 等你確認的那幾次
   * - 還暫停在等你確認（Agent 找得到，09 §21）：接回來照樣等，24 小時從暫停的時間算
   * - 其他的接不回來 → 記失敗並通知一次（2026-12-01 任務跑到一半 App 重開，紀錄一直停在「執行中」、只留下空的對話）
   */
  private async recover(): Promise<void> {
    const parked = await this.d.suspended().catch(() => [] as SuspendedRun[]);
    for (const t of this.d.store.listAll())
      for (const r of t.runs ?? [])
        if (r.status === 'running' || r.status === 'waiting') {
          const s = r.threadId ? parked.find((x) => x.threadId === r.threadId) : undefined;
          if (s && r.card) {
            this.cards.set(s.runId, { taskId: t.id, at: r.at });
            this.d.store.updateRun(t.id, r.at, { status: 'waiting' });
            continue;
          }
          if (s && !this.cur) {
            this.cur = {
              task: t,
              at: r.at,
              makeup: !!r.makeup,
              runId: s.runId,
              threadId: s.threadId,
              answer: '',
              error: '',
              waiting: true,
              timedOut: false,
            };
            this.d.store.updateRun(t.id, r.at, { status: 'waiting' });
            continue;
          }
          this.d.store.updateRun(t.id, r.at, { status: 'failed' });
          this.d.notify(
            `任務沒有做完：${taskName(t)}${r.makeup ? '（補做）' : ''}`,
            'App 結束時還在執行，這次沒有做完',
            r.threadId ? { profileId: t.profileId, threadId: r.threadId } : { profileId: t.profileId },
          );
          this.d.log.warn('任務上次沒有做完');
        }
    this.d.onChanged();
  }

  /** App 結束：正在跑的那次記成失敗（不發通知，下次開啟在最近執行看得到）；等你確認中的照樣等，下次開啟接回 */
  shutdown(): void {
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    const c = this.cur;
    if (!c) return;
    if (!c.waiting) this.d.store.updateRun(c.task.id, c.at, { status: 'failed' });
    this.cur = null;
  }

  /** Agent 運作中：第一次先對過上次留下的執行紀錄；排隊的接著跑；等你確認的期限重新排 */
  async agentUp(): Promise<void> {
    if (!this.recovered) {
      await this.recover();
      this.recovered = true;
    }
    this.scheduleWait();
    void this.next();
  }

  /**
   * 等你確認的期限（09 §21 決定 ④）：從 Agent 回報的暫停時間算 24 小時，到了就停止（通知寫「24 小時沒有回應確認」）。
   * 期限之前排一個計時器到期限再檢查一次；Agent 回報的暫停時間是唯一的依據
   */
  private scheduleWait(): void {
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    const c = this.cur;
    if (!c?.waiting) return;
    void this.d.suspended().then(
      (list) => {
        const s = list.find((x) => x.runId === c.runId);
        if (!s || this.cur !== c || !c.waiting) return;
        const left = Date.parse(s.suspendedAt) + WAIT_MAX_MS - this.now();
        if (left <= 0) {
          c.timedOut = true;
          void this.d.stop(c.runId).catch(() => {});
          return;
        }
        this.waitTimer = setTimeout(() => this.scheduleWait(), Math.min(left, 2 ** 31 - 1));
      },
      () => {},
    );
  }

  private setStatus(c: Current, status: TaskRun['status']): void {
    this.d.store.updateRun(c.task.id, c.at, { status });
    this.d.onChanged();
  }
}
