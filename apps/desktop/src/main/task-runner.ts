// 任務執行（07 §5.9 ③④、09 §19 決定 ②③⑤）：「讓助理做事」的任務每一次執行都記在這裡
// - 時間到、馬上執行一次：一次只開始一個，其他排隊（排隊記在執行紀錄裡，App 重開後接著跑）；等你確認的不佔位置；每次開一個新對話（標題「名稱（12/1）」、對話記著任務）
// - 打 / 選的：在目前的對話裡馬上開始，不排隊（runHere）；開始之後跟上面完全一樣（佔一個位置、紀錄、通知、等確認的期限）
// - 送給助理的內容三種入口同一份（handlers 的 taskArgs）：任務所屬個人檔案的設定、任務的指令、指定的 Skill、預先允許的工具
// - 等你確認（沒預先允許的操作）：發通知「任務等你確認」，24 小時沒回應就停止並通知
//   24 小時從 Agent 回報的暫停時間（SuspendedRun.suspendedAt）算，不另外記（09 §21 決定 ④）
// - 結束：完成（做完通知可以關）；沒做完（步數上限、被截斷、沒寫出回答）、失敗一律通知；點通知打開那個對話
// - 等的時候 Agent 重新啟動或 App 結束：暫停的狀態存在資料庫裡，接得回來（09 §21）；沒在等確認的那次接不回來，標失敗並通知
import {
  errText,
  isCutReason,
  plainText,
  PREVIEW_MAX,
  type ChatEvent,
  type FinishReason,
  type SuspendedRun,
  type Task,
  type TaskRun,
  type ThreadTask,
} from '@projecta/shared';
import type { Logger } from '@projecta/shared/node';
import type { TaskStore } from './store/tasks.js';

/** 等你確認最多等多久 */
export const WAIT_MAX_MS = 24 * 60 * 60_000;
/** 通知裡寫的期限（跟著 WAIT_MAX_MS） */
const WAIT_TEXT = `${WAIT_MAX_MS / 3_600_000} 小時`;

interface TaskRunnerDeps {
  store: TaskStore;
  /** 開新對話送出（handlers 的 tasks.startRun）：對話的固定標題、記著是哪個任務的哪一次 */
  start: (task: Task, thread: ThreadTask & { title: string }) => Promise<Sent>;
  /** 停止（等你確認超過 24 小時） */
  stop: (runId: string) => Promise<unknown>;
  /** 系統通知；點了打開那個對話 */
  /** open：點了打開那段對話；還沒有對話（開始不了）就到任務頁選好那個任務（UI-37 ⑤） */
  notify: (title: string, body: string, open: { profileId: string; threadId?: string; taskId?: string }) => void;
  /** 任務的執行紀錄有變動（設定頁） */
  onChanged: () => void;
  /** 暫停中、等使用者確認的回答（Agent 的 chat.suspended） */
  suspended: () => Promise<SuspendedRun[]>;
  log: Logger;
  /** Agent 運作中才送（還沒好的先排著，等 Agent 好了再跑） */
  ready: () => boolean;
  now?: () => number;
}

/** 送出的結果：回答 ID、對話；queued 是排在同一個對話前一個回答後面、還沒開始（打 / 選的才會） */
interface Sent {
  runId: string;
  threadId: string;
  queued?: boolean;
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
  /** 排在同一個對話前一個回答後面，還沒開始 */
  queued: boolean;
  timedOut: boolean;
}

/** 通知寫回答的第一行：跳過空行，拿掉 Markdown 符號（跟側欄的回答開頭同一套 plainText） */
export function firstLine(md: string): string {
  return (
    md
      .split('\n')
      .map(plainText)
      .find((l) => l)
      ?.slice(0, PREVIEW_MAX) ?? ''
  );
}

/** 回答結束的原因 → 執行紀錄的狀態 */
const runStatus = (reason: FinishReason): TaskRun['status'] =>
  reason === 'complete' ? 'done' : isCutReason(reason) ? 'incomplete' : reason === 'stopped' ? 'stopped' : 'failed';

/** 通知裡的任務名稱：補做的加「（補做）」 */
const noteName = (t: Task, makeup: boolean): string => t.name + (makeup ? '（補做）' : '');

/** 點通知打開哪裡：有對話就打開那個對話 */
const openOf = (profileId: string, threadId?: string) => (threadId ? { profileId, threadId } : { profileId });

/** 開始了的那一次（剛開始、或從上次等你確認接回來） */
const newCurrent = (
  task: Task,
  at: string,
  makeup: boolean,
  runId: string,
  threadId: string,
  waiting: boolean,
  queued = false,
): Current => ({ task, at, makeup, runId, threadId, answer: '', error: '', waiting, queued, timedOut: false });

/** 對話標題：「名稱（12/1）」 */
const runTitle = (t: Task, at: Date): string => `${t.name}（${at.getMonth() + 1}/${at.getDate()}）`;

export class TaskRunner {
  /** 開始了、還沒結束的那幾次（回答 ID → 那一次）：排隊開始的、打 / 在對話裡開始的、等你確認或回覆後接著跑的 */
  private readonly runs = new Map<string, Current>();
  /** 正在送出、還沒拿到回答 ID 的任務（任務 ID） */
  private readonly sending = new Set<string>();
  private readonly now: () => number;
  /** 等你確認的期限到了要檢查（到期時間從暫停的時間算） */
  private waitTimer: ReturnType<typeof setTimeout> | null = null;
  /** App 啟動後第一次 Agent 運作時，先對過上次留下的執行紀錄才開始跑 */
  private recovered = false;

  constructor(private readonly d: TaskRunnerDeps) {
    this.now = d.now ?? Date.now;
  }

  /** 現在可以開始下一個：Agent 運作中，沒有正在送出、正在跑的（等你確認的、在對話裡還沒輪到的不算） */
  private free(): boolean {
    return (
      !this.sending.size &&
      this.recovered &&
      this.d.ready() &&
      ![...this.runs.values()].some((c) => !c.waiting && !c.queued)
    );
  }

  /** 這個任務上一次還沒結束：排隊中、等你確認看存著的紀錄；執行中、正在送出看這次 App 開著時開始的 */
  private busy(task: Task): boolean {
    return (
      this.d.store.hasPendingRun(task.id) ||
      this.sending.has(task.id) ||
      [...this.runs.values()].some((c) => c.task.id === task.id)
    );
  }

  /**
   * 排進去：記一筆「排隊中」（存在 tasks.json，App 重開後接著跑），一次開始一個。
   * 同一個任務上一次還沒結束：不排，回 busy，由呼叫的人決定怎麼說
   */
  enqueue(task: Task, makeup = false): 'busy' | 'queued' | 'started' {
    if (this.busy(task)) return 'busy';
    const free = this.free();
    this.d.store.addRun(task.id, {
      at: new Date(this.now()).toISOString(),
      status: 'queued',
      ...(makeup ? { makeup: true } : {}),
    });
    this.d.onChanged();
    void this.next();
    return free ? 'started' : 'queued';
  }

  /** 時間到（或補做）：上一次還沒結束就記一筆「錯過」，不再排一次（跟 App 沒開時只補最近一次一樣，09 §19 決定 ④） */
  due(task: Task, makeup: boolean): void {
    if (this.enqueue(task, makeup) !== 'busy') return;
    this.d.store.addRun(task.id, { at: new Date(this.now()).toISOString(), status: 'missed' });
    this.d.log.info('任務到點時上一次還沒結束，記錯過');
    this.d.onChanged();
  }

  private async next(): Promise<void> {
    if (!this.free()) return;
    const q = this.d.store.queuedRuns()[0];
    if (!q) return;
    const { task, run } = q;
    // 以 store 現在的內容為準：排隊期間暫停、改成只提醒的不做，那筆「排隊中」拿掉（刪掉的任務連紀錄一起沒了）
    if (task.action.kind !== 'run' || task.paused) {
      this.d.store.removeRun(task.id, run.at);
      this.d.log.info('任務排隊期間暫停或改了，跳過');
      this.d.onChanged();
      return this.next();
    }
    this.sending.add(task.id);
    const atDate = new Date(this.now());
    const at = atDate.toISOString();
    const makeup = !!run.makeup;
    try {
      const r = await this.d.start(task, {
        id: task.id,
        name: task.name,
        at,
        ...(makeup ? { makeup: true } : {}),
        title: runTitle(task, atDate),
      });
      this.runs.set(r.runId, newCurrent(task, at, makeup, r.runId, r.threadId, false));
      this.d.store.updateRun(task.id, run.at, { at, threadId: r.threadId, status: 'running' });
      this.d.log.info('任務開始', { makeup });
    } catch (e) {
      // 開始不了（例如還沒設定 LLM、指定的 Skill 沒有啟用）：記失敗、通知，換下一個
      this.d.store.updateRun(task.id, run.at, { at, status: 'failed' });
      this.d.notify(`任務失敗：${noteName(task, makeup)}`, errText(e), { profileId: task.profileId, taskId: task.id });
      this.d.log.warn('任務沒辦法開始');
    } finally {
      this.sending.delete(task.id);
    }
    this.d.onChanged();
    void this.next();
  }

  /**
   * 打 / 選的任務（09 §19 決定 ⑤）：在目前的對話裡馬上開始，不排隊（你就在對話前面，補充的話和附件也只在這次送出裡）。
   * 同一個任務上一次還沒結束：不送，回 busy。送出之後記一筆執行，跟排隊開始的那幾次一起記在 runs。
   * 那個對話前一個回答還沒結束（例如停在確認卡）時它還沒開始，不佔位置，時間到的任務不用等它
   */
  async runHere<T extends Sent>(task: Task, send: () => Promise<T>): Promise<T | 'busy'> {
    if (this.busy(task)) return 'busy';
    this.sending.add(task.id);
    try {
      const r = await send();
      const at = new Date(this.now()).toISOString();
      this.runs.set(r.runId, newCurrent(task, at, false, r.runId, r.threadId, false, !!r.queued));
      this.d.store.addRun(task.id, { at, threadId: r.threadId, status: 'running' });
      this.d.log.info('任務開始（在對話裡）');
      this.d.onChanged();
      return r;
    } finally {
      this.sending.delete(task.id);
      // 沒送出去的話位置空出來了，排隊的接著跑
      void this.next();
    }
  }

  /** Agent 的事件（index.ts 轉進來）：開始了還沒結束的那幾次 */
  onEvent(e: ChatEvent): void {
    const c = this.runs.get(e.runId);
    if (!c) return;
    const name = noteName(c.task, c.makeup);
    const open = openOf(c.task.profileId, c.threadId);
    switch (e.type) {
      case 'state':
        // 在對話裡排在前一個回答後面的那次輪到了
        if (e.state === 'thinking') c.queued = false;
        break;
      case 'text':
        if (c.answer.length < 2_000) c.answer += e.text;
        break;
      // 用了工具：前面的文字是開場白（「好的，我來整理…」），通知寫的是最後一段（工具之後的結果，全面檢查 08A-7）
      case 'toolCall':
        c.answer = '';
        break;
      case 'error':
        c.error = e.message;
        break;
      case 'approvalRequired':
        // 沒預先允許的操作：暫停等你（決定 ③）；等的時候不佔位置，排隊的下一個先開始
        if (c.waiting) break;
        c.waiting = true;
        this.setStatus(c, 'waiting');
        // MCP 伺服器的登入過期（UI-14 ⑥）：要使用者重新登入，不是預先允許的問題；跟另外兩種同一種寫法（UI-36 ②）
        if (e.login) this.d.notify(`任務等你登入：${name}`, `${e.login.server} 要重新登入（${WAIT_TEXT}內）`, open);
        // MCP 伺服器要你填資料（技術驗證 45）：預先允許管不到，每次都要回答
        else if (e.input)
          this.d.notify(`任務等你回答：${name}`, `${e.input.server} 需要你回答，打開對話回答（${WAIT_TEXT}內）`, open);
        // 沒預先允許的，或讀過 MCP 工具的結果之後要改東西的（預先允許這次不算，UI-27）：原因寫在對話裡的卡片上
        else this.d.notify(`任務等你確認：${name}`, `有一個操作要先問你，打開對話確認（${WAIT_TEXT}內）`, open);
        this.scheduleWait();
        void this.next();
        break;
      case 'userResponded':
        c.waiting = false;
        this.scheduleWait();
        this.setStatus(c, 'running');
        break;
      case 'finish': {
        this.runs.delete(e.runId);
        this.scheduleWait();
        const status = runStatus(e.reason);
        this.setStatus(c, status);
        if (status === 'done') {
          if (c.task.notify !== false) this.d.notify(`任務完成：${name}`, firstLine(c.answer) || '已完成', open);
        } else if (status === 'incomplete')
          this.d.notify(
            `任務沒做完：${name}`,
            `${e.reason === 'stepLimit' ? '已達步數上限' : '回答沒有說完'}，打開對話按「繼續」`,
            open,
          );
        else if (c.timedOut) this.d.notify(`任務已停止：${name}`, `${WAIT_TEXT}沒有回應確認`, open);
        else if (status === 'failed') this.d.notify(`任務失敗：${name}`, c.error || '執行時出錯', open);
        this.d.log.info('任務結束', { status });
        void this.next();
        break;
      }
    }
  }

  /**
   * Agent 停了（當掉、重新啟動）：等你確認中的存在資料庫裡，Agent 回來會接回（09 §21），照樣等；
   * 其他正在跑的接不回來，標失敗並通知；排隊的等 Agent 回來再跑
   */
  agentDown(): void {
    for (const [runId, c] of this.runs) {
      if (c.waiting) continue;
      this.runs.delete(runId);
      this.setStatus(c, 'failed');
      this.d.notify(
        `任務失敗：${noteName(c.task, c.makeup)}`,
        '助理重新啟動，這次沒有做完',
        openOf(c.task.profileId, c.threadId),
      );
      this.d.log.warn('任務中斷：Agent 停了');
    }
  }

  /**
   * App 啟動後 Agent 第一次運作時：上次結束（正常結束、當掉、被直接關掉都一樣）時還在執行 / 等你確認的那幾次
   * - 還暫停在等你確認（Agent 找得到，09 §21）：接回來照樣等，24 小時從暫停的時間算
   * - 其他的接不回來 → 記失敗並通知一次（2026-12-01 任務跑到一半 App 重開，紀錄一直停在「執行中」、只留下空的對話）
   * 排隊中的不用處理：紀錄還在，接著跑。
   * 上次留下的先列出來才問 Agent：問的這段時間裡這次才開始的（打 / 在對話裡選的）不是上次留下的
   */
  private async recover(): Promise<void> {
    const left = this.d.store
      .listAll()
      .flatMap((t) =>
        (t.runs ?? []).filter((r) => r.status === 'running' || r.status === 'waiting').map((r) => ({ t, r })),
      );
    const parked = await this.d.suspended().catch(() => [] as SuspendedRun[]);
    for (const { t, r } of left) {
      const s = r.threadId ? parked.find((x) => x.threadId === r.threadId) : undefined;
      if (s) {
        this.runs.set(s.runId, newCurrent(t, r.at, !!r.makeup, s.runId, s.threadId, true));
        this.d.store.updateRun(t.id, r.at, { status: 'waiting' });
        continue;
      }
      this.d.store.updateRun(t.id, r.at, { status: 'failed' });
      this.d.notify(
        `任務沒做完：${noteName(t, !!r.makeup)}`,
        'App 結束時還在執行，這次沒有做完',
        openOf(t.profileId, r.threadId),
      );
      this.d.log.warn('任務上次沒有做完');
    }
    this.d.onChanged();
  }

  /**
   * App 結束：之後 Agent 的收尾事件不再處理。執行紀錄不動：正在跑的那次下次開啟時記失敗並通知、等你確認的接回、
   * 排隊中的接著跑（都在 recover，跟當掉、被直接關掉同一條路）
   */
  /** 這個回答是任務的一次執行嗎（一般對話等你確認的通知不重複發；結束 App 時分開數，UI-37） */
  has(runId: string): boolean {
    return this.runs.has(runId);
  }

  shutdown(): void {
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    this.runs.clear();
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
   * 排一個計時器到最早的期限再檢查一次；Agent 回報的暫停時間是唯一的依據
   */
  private scheduleWait(): void {
    if (this.waitTimer) clearTimeout(this.waitTimer);
    this.waitTimer = null;
    if (![...this.runs.values()].some((c) => c.waiting)) return;
    void this.d.suspended().then(
      (list) => {
        if (this.waitTimer) return;
        let soonest = Infinity;
        for (const c of this.runs.values()) {
          const s = c.waiting ? list.find((x) => x.runId === c.runId) : undefined;
          if (!s) continue;
          const left = Date.parse(s.suspendedAt) + WAIT_MAX_MS - this.now();
          if (left <= 0) {
            c.timedOut = true;
            void this.d.stop(c.runId).catch(() => {});
          } else soonest = Math.min(soonest, left);
        }
        if (soonest < Infinity) this.waitTimer = setTimeout(() => this.scheduleWait(), Math.min(soonest, 2 ** 31 - 1));
      },
      () => {},
    );
  }

  private setStatus(c: Current, status: TaskRun['status']): void {
    this.d.store.updateRun(c.task.id, c.at, { status });
    this.d.onChanged();
  }
}
