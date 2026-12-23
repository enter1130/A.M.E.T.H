// 任務（07 §5、§5.9、09 §19）：Main 保存在 tasks.json。提醒就是「只提醒」的任務，設定頁和對話裡建立的都走 save 這一條
import path from 'node:path';
import {
  checkTaskDraft,
  DAY_MS,
  dueAt,
  isRecurring,
  nextRun,
  TASK_KEEP_DAYS,
  NAME_MAX,
  TASK_NOT_FOUND,
  TASK_CHANGED,
  taskDraftChanges,
  taskDraftOf,
  parseMcpPreallowKey,
  TASK_PREALLOW,
  TASK_RUNS_KEEP,
  type Task,
  type TaskDraft,
  type TaskRun,
  type TaskTrigger,
  UserError,
} from '@projecta/shared';
import { newId } from './config.js';
import { hasList, JsonFile, readJson } from './json-file.js';

/** 2026-12-17 以前存的樣子：單次提醒可以沒有名稱；狀態有「已提醒」「已取消」 */
type StoredTask = Omit<Task, 'name' | 'status'> & { name?: string; status: Task['status'] | 'notified' | 'cancelled' };

/**
 * 讀檔時整理成現在的樣子（只在這裡）：
 * - 沒有名稱的單次提醒：名稱用提醒內容（太長截短）
 * - 「已提醒」改叫「已結束」；「已取消」的拿掉（以前刪除提醒是藏起來 30 天，現在刪除就是真的刪掉）
 * - 錯過的提醒補一筆「錯過」的執行紀錄（現在錯過時會記；按「知道了」移到已結束後，清單照這筆寫「錯過了」）
 * - 暫停只有重複的任務有（以前暫停的單次、手動任務取消暫停）
 */
function upgrade(list: StoredTask[]): Task[] {
  return list.flatMap((t) => {
    if (t.status === 'cancelled') return [];
    const text = t.action.kind === 'remind' ? t.action.text : t.action.prompt;
    const { paused, ...rest } = t;
    return [
      {
        ...rest,
        name: t.name || text.slice(0, NAME_MAX),
        status: t.status === 'notified' ? 'ended' : t.status,
        ...(paused && isRecurring(t.trigger) ? { paused } : {}),
        ...(t.status === 'missed' && !t.runs?.length ? { runs: [{ at: t.updatedAt, status: 'missed' as const }] } : {}),
      },
    ];
  });
}

export class TaskStore {
  private readonly file: JsonFile<{ tasks: Task[] }>;

  /**
   * mcpAsks：MCP 伺服器的這個工具權限是不是「詢問」（預先允許只收這些，09 §34）
   */
  constructor(
    dir: string,
    private readonly mcpAsks: (serverId: string, tool: string) => boolean,
    private readonly now: () => number = Date.now,
  ) {
    const file = path.join(dir, 'tasks.json');
    const { tasks } = readJson<{ tasks: StoredTask[] }>(file, { tasks: [] }, hasList('tasks'));
    this.file = new JsonFile(file, { tasks: upgrade(tasks) });
    this.prune();
  }

  private get tasks(): Task[] {
    return this.file.data.tasks;
  }

  /**
   * 新增或修改任務（設定頁、對話中的「新增任務」「修改任務」卡，09 §19）：檢查內容（跟表單同一份 checkTaskDraft）、算下一次。
   * 修改：這個個人檔案的都可以改（等待中、錯過了、已結束），存完回到等待中；保留執行紀錄。
   * 暫停照表單的（UI-42，只有重複的有）。「什麼時候」沒改、也不是從暫停改成繼續的等待中任務，下一次的時間不動
   */
  save(profileId: string, threadId: string | null, draft: TaskDraft, id?: string, base?: TaskDraft): Task {
    const old = id ? this.mine(id, profileId) : undefined;
    // 打開之後別的地方改過（設定頁和對話裡的修改卡同時開著）：不存，不蓋掉那邊的（全面檢查 08A-15、08C-12）
    if (old && base && taskDraftChanges(base, taskDraftOf(old)).length) throw new UserError(TASK_CHANGED);
    const r = checkTaskDraft(draft, this.now());
    if ('problem' in r) throw new UserError(r.problem);
    const { name, trigger, action, notify, paused } = r.draft;
    // 預先允許只留現在還可以預先允許的（需確認等級的，09 §19、§34）：MCP 工具的權限之後改成「允許」「封鎖」，
    // 任務上留著的那一筆表單已經不列，存的時候在這裡拿掉
    const allow = [...new Set((r.draft.allow ?? []).filter((x) => this.preallowed(x)))];
    const sameTime =
      old?.status === 'pending' && !(old.paused && !paused) && JSON.stringify(old.trigger) === JSON.stringify(trigger);
    const iso = new Date(this.now()).toISOString();
    const task: Task = {
      id: old?.id ?? newId('task'),
      profileId,
      threadId: old ? old.threadId : threadId,
      name,
      trigger,
      action,
      ...(allow.length ? { allow } : {}),
      ...(notify === undefined ? {} : { notify }),
      ...(paused ? { paused: true } : {}),
      next: sameTime ? old.next : this.nextOf(trigger),
      ...(old?.runs ? { runs: old.runs } : {}),
      createdAt: old?.createdAt ?? iso,
      updatedAt: iso,
      status: 'pending',
    };
    this.file.edit((d) => {
      if (old) d.tasks[d.tasks.indexOf(old)] = task;
      else d.tasks.push(task);
    });
    return task;
  }

  /** 可以預先允許的：內建的需確認工具（TASK_PREALLOW），或 MCP 伺服器上權限是「詢問」的工具 */
  private preallowed(key: unknown): boolean {
    if (typeof key !== 'string') return false;
    if (TASK_PREALLOW.some((x) => x.tool === key)) return true;
    const m = parseMcpPreallowKey(key);
    return !!m && this.mcpAsks(m.serverId, m.tool);
  }

  /** 預先允許了這個 MCP 伺服器的工具的任務（刪伺服器的確認框列出來，UI-36 ⑤） */
  usingMcp(serverId: string): Task[] {
    return this.tasks.filter((t) => t.allow?.some((k) => parseMcpPreallowKey(k)?.serverId === serverId));
  }

  /** 刪伺服器時：任務裡對它的預先允許一起拿掉（2026-12-18 使用者決定） */
  dropMcp(serverId: string): void {
    const hit = this.usingMcp(serverId);
    if (!hit.length) return;
    this.file.edit(() => {
      for (const t of hit) {
        const allow = t.allow!.filter((k) => parseMcpPreallowKey(k)?.serverId !== serverId);
        if (allow.length) t.allow = allow;
        else delete t.allow;
      }
    });
  }

  /** 刪對話時：用那段對話的執行標成「對話已刪除」（UI-43）；有改到才回 true */
  dropThread(threadId: string): boolean {
    const hit = this.tasks.flatMap((t) => (t.runs ?? []).filter((r) => r.threadId === threadId && !r.threadGone));
    if (!hit.length) return false;
    // 對話已經刪掉了
    this.file.record(() => {
      for (const r of hit) r.threadGone = true;
    });
    return true;
  }

  /** 刪除（設定頁、對話中的 deleteTask，09 §29 ③）：這個個人檔案的都可以刪，從檔案拿掉（執行紀錄一起；執行過的對話留著） */
  remove(id: string, profileId: string): Task {
    const t = this.mine(id, profileId);
    this.file.edit((d) => void (d.tasks = d.tasks.filter((x) => x !== t)));
    return t;
  }

  /** 錯過的按「知道了」：移到已結束 */
  ack(id: string, profileId: string): void {
    const t = this.mine(id, profileId);
    if (t.status !== 'missed') throw new UserError(TASK_NOT_FOUND);
    this.file.edit(() => this.changeStatus([id], 'ended'));
  }

  /** 等待中、指定了這個 Skill 的任務（所有個人檔案；刪 Skill 的確認列出來，UI-40） */
  usingSkill(skillId: string): Task[] {
    return this.tasks.filter(
      (t) => t.status === 'pending' && t.action.kind === 'run' && t.action.skill?.id === skillId,
    );
  }

  /** 刪 Skill 時（UI-40）：指定它的重複任務暫停（不會每次到點都失敗）；單次、手動的沒有暫停，照原本留著 */
  pauseForSkill(skillId: string): void {
    const hit = this.usingSkill(skillId).filter((t) => isRecurring(t.trigger) && !t.paused);
    if (!hit.length) return;
    const iso = new Date(this.now()).toISOString();
    this.file.edit(() => {
      for (const t of hit) {
        t.paused = true;
        t.updatedAt = iso;
      }
    });
  }

  /** 暫停 / 繼續（只有重複的任務；單次的取消或改時間，手動的沒有時間可以停）：繼續時從現在重算下一次 */
  setPaused(id: string, profileId: string, paused: boolean): Task {
    const t = this.pendingOf(id, profileId);
    if (!isRecurring(t.trigger)) throw new UserError('只有重複的任務可以暫停');
    this.file.edit(() => {
      t.paused = paused || undefined;
      if (!paused) t.next = this.nextOf(t.trigger);
      t.updatedAt = new Date(this.now()).toISOString();
    });
    return t;
  }

  /** 重複的任務到點了：算下一次（從現在之後） */
  advance(id: string): void {
    const t = this.get(id);
    if (!t) return;
    this.file.record(() => void (t.next = this.nextOf(t.trigger)));
  }

  /** 記一次執行（新的在前，最多留 TASK_RUNS_KEEP 次） */
  addRun(id: string, run: TaskRun): void {
    const t = this.get(id);
    if (!t) return;
    // 還沒結束的（排隊中、執行中、等你確認）不管多舊都留著：不然之後找不到那一筆來改狀態
    const runs = [run, ...(t.runs ?? [])].filter((r, i) => i < TASK_RUNS_KEEP || OPEN_RUN.includes(r.status));
    this.file.record(() => void (t.runs = runs));
  }

  /** 拿掉某一次執行（排隊中、輪到時不做的那一筆） */
  removeRun(id: string, at: string): void {
    const t = this.get(id);
    if (!t?.runs) return;
    const runs = t.runs.filter((x) => x.at !== at);
    this.file.record(() => {
      if (runs.length) t.runs = runs;
      else delete t.runs;
    });
  }

  /**
   * 這個任務有排隊中、等你確認的執行。「執行中」不看這裡的紀錄：
   * 上次 App 結束時留下的「執行中」已經接不回來了，正在跑的由 task-runner 自己記
   */
  hasPendingRun(id: string): boolean {
    return !!this.get(id)?.runs?.some((r) => r.status === 'queued' || r.status === 'waiting');
  }

  /** 排隊中的執行（全部個人檔案，先排的在前） */
  queuedRuns(): { task: Task; run: TaskRun }[] {
    return this.tasks
      .flatMap((task) => (task.runs ?? []).filter((r) => r.status === 'queued').map((run) => ({ task, run })))
      .sort((a, b) => a.run.at.localeCompare(b.run.at));
  }

  /** 改某一次執行的狀態（用開始時間找那一筆） */
  updateRun(id: string, at: string, patch: Partial<TaskRun>): void {
    const r = this.get(id)?.runs?.find((x) => x.at === at);
    if (!r) return;
    this.file.record(() => void Object.assign(r, patch));
  }

  /** 全部的任務（全部個人檔案；啟動時找上次沒做完的執行） */
  listAll(): readonly Task[] {
    return this.tasks;
  }

  get(id: string): Task | undefined {
    return this.tasks.find((t) => t.id === id);
  }

  /** 這個個人檔案的任務（修改、刪除、知道了；不管狀態）；沒有就是「找不到」 */
  mine(id: string, profileId: string): Task {
    const t = this.get(id);
    if (!t || t.profileId !== profileId) throw new UserError(TASK_NOT_FOUND);
    return t;
  }

  /** 這個個人檔案、還在等待中的任務（暫停用）；沒有就是「找不到」 */
  pendingOf(id: string, profileId: string): Task {
    const t = this.mine(id, profileId);
    if (t.status !== 'pending') throw new UserError(TASK_NOT_FOUND);
    return t;
  }

  /**
   * 現在手動執行（馬上執行一次、打 / 選的任務卡、任務的回答按重試或繼續）：沒暫停的（全面檢查第一組 ①）。
   * 已結束、錯過的也可以（只是再跑一次，不改任務的狀態）；刪掉的、清掉的就是「找不到」
   */
  runnableOf(id: string, profileId: string): Task {
    const t = this.mine(id, profileId);
    if (t.paused) throw new UserError('這個任務已暫停，請先按繼續');
    return t;
  }

  /** 等待中、有時間要計的（全部個人檔案；照時間排）：單次看設定的時間、重複看下一次；手動和暫停不算 */
  pending(): Task[] {
    return this.tasks
      .filter((t) => t.status === 'pending' && dueAt(t))
      .sort((a, b) => dueAt(a)!.localeCompare(dueAt(b)!));
  }

  /**
   * 這個個人檔案的任務（設定頁「任務」、助理的 listTasks 同一份）：錯過的在前面，接著等待中的（有時間的照時間，手動和暫停的在最後），
   * 最後是已結束的（新的在前）
   */
  listFor(profileId: string): Task[] {
    const mine = this.tasks.filter((t) => t.profileId === profileId);
    // 沒有時間的（手動、暫停）排最後。直接比字串：localeCompare 會把符號排在數字前面
    const key = (t: Task) => dueAt(t) ?? '~';
    const by = (s: Task['status']) =>
      mine.filter((t) => t.status === s).sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    return [...by('missed'), ...by('pending'), ...by('ended').reverse()];
  }

  private nextOf(trigger: TaskTrigger): string | null {
    return nextRun(trigger, new Date(this.now()))?.toISOString() ?? null;
  }

  /** 有錯過任務的個人檔案（選單的紅點） */
  profilesWithMissed(): Set<string> {
    return new Set(this.tasks.filter((t) => t.status === 'missed').map((t) => t.profileId));
  }

  /** 到點、錯過了 */
  setStatus(ids: string[], status: Task['status']): void {
    if (ids.length) this.file.record(() => this.changeStatus(ids, status));
  }

  private changeStatus(ids: string[], status: Task['status']): void {
    const iso = new Date(this.now()).toISOString();
    for (const t of this.tasks)
      if (ids.includes(t.id)) {
        t.status = status;
        t.updatedAt = iso;
      }
  }

  /** 刪除個人檔案時：它的任務全部刪掉（10 §5.3） */
  removeProfile(profileId: string): number {
    const n = this.tasks.length;
    const left = this.tasks.filter((t) => t.profileId !== profileId);
    if (left.length !== n) this.file.edit((d) => void (d.tasks = left));
    return n - left.length;
  }

  /** 已結束超過 TASK_KEEP_DAYS 天的刪掉，檔案不會一直變大 */
  private prune(): void {
    const limit = this.now() - TASK_KEEP_DAYS * DAY_MS;
    const left = this.tasks.filter((t) => t.status !== 'ended' || new Date(t.updatedAt).getTime() >= limit);
    if (left.length !== this.tasks.length) this.file.record((d) => void (d.tasks = left));
  }
}

const OPEN_RUN: readonly TaskRun['status'][] = ['queued', 'running', 'waiting'];
