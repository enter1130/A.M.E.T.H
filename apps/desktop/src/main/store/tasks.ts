// 任務（07 §5、§5.9）：Main 保存在 tasks.json；第一版只有提醒（單次定時＋只提醒），第二版加上重複、手動、讓助理做事（09 §19）
import path from 'node:path';
import {
  dueAt,
  fmtTaskTime,
  nextRun,
  TASK_KEEP_DAYS,
  TASK_NAME_MAX,
  TASK_PREALLOW,
  TASK_PROMPT_MAX,
  TASK_RUNS_KEEP,
  TASK_TEXT_MAX,
  type Reminder,
  type Task,
  type TaskAction,
  type TaskDraft,
  type TaskRun,
  type TaskTrigger,
} from '@projecta/shared';
import { UserError } from './config.js';
import { readJson, writeJson } from './json-file.js';

const DAY = 864e5;
const newId = () => `task-${crypto.randomUUID().slice(0, 8)}`;

export interface CreateTask {
  profileId: string;
  threadId: string | null;
  at: unknown;
  text: unknown;
}

export class TaskStore {
  private readonly file: string;
  private tasks: Task[];

  constructor(
    dir: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = path.join(dir, 'tasks.json');
    this.tasks = readJson<{ tasks: Task[] }>(this.file, { tasks: [] }).tasks ?? [];
    this.prune();
  }

  /** 建立提醒：時間要是以後的、內容不能空白（Agent 的工具會把原因交回模型） */
  create(c: CreateTask): Reminder {
    const text = String(c.text ?? '').trim();
    if (!text) throw new UserError('提醒內容不能空白');
    if (text.length > TASK_TEXT_MAX) throw new UserError(`提醒內容最多 ${TASK_TEXT_MAX} 個字`);
    const t = new Date(String(c.at ?? ''));
    if (Number.isNaN(t.getTime()))
      throw new UserError('時間格式不正確，請用 2026-11-28T17:00 這樣的格式（本地時間，可以加時區）');
    if (t.getTime() <= this.now()) throw new UserError(`這個時間已經過了：${fmtTaskTime(t)}，請確認日期和時間`);
    const iso = new Date(this.now()).toISOString();
    const task: Reminder = {
      id: newId(),
      profileId: c.profileId,
      threadId: c.threadId,
      trigger: { kind: 'once', at: t.toISOString() },
      action: { kind: 'remind', text },
      createdAt: iso,
      updatedAt: iso,
      status: 'pending',
    };
    this.tasks.push(task);
    this.save_();
    return task;
  }

  /**
   * 新增或修改任務（設定頁、對話中的「建立任務」確認卡，09 §19）：檢查內容、算下一次。
   * 修改時保留執行紀錄、暫停；改了時間就重算下一次
   */
  save(profileId: string, threadId: string | null, draft: TaskDraft, id?: string): Task {
    const old = id ? this.get(id) : undefined;
    if (id && (!old || old.profileId !== profileId || old.status !== 'pending'))
      throw new UserError('找不到這個任務，可能已經刪除了');
    const name = String(draft?.name ?? '').trim();
    if (!name) throw new UserError('請填任務名稱');
    if (name.length > TASK_NAME_MAX) throw new UserError(`任務名稱最多 ${TASK_NAME_MAX} 個字`);
    const trigger = cleanTrigger(draft?.trigger, this.now());
    const action = cleanAction(draft?.action);
    // 預先允許只收清單上的（需確認等級，09 §19）：設定頁、對話卡兩條路都在這裡檢查
    const preallow = new Set(TASK_PREALLOW.map((x) => x.tool));
    const allow = [...new Set((Array.isArray(draft?.allow) ? draft.allow : []).filter((x) => preallow.has(x)))];
    const iso = new Date(this.now()).toISOString();
    const task: Task = {
      id: old?.id ?? newId(),
      profileId,
      threadId: old ? old.threadId : threadId,
      name,
      trigger,
      action,
      ...(allow.length ? { allow } : {}),
      notify: draft?.notify !== false,
      ...(old?.paused ? { paused: true } : {}),
      next: this.nextOf(trigger),
      ...(old?.runs ? { runs: old.runs } : {}),
      createdAt: old?.createdAt ?? iso,
      updatedAt: iso,
      status: 'pending',
    };
    if (old) this.tasks[this.tasks.indexOf(old)] = task;
    else this.tasks.push(task);
    this.save_();
    return task;
  }

  /** 刪除（設定頁）：只能刪自己個人檔案的 */
  remove(id: string, profileId: string): Task {
    const t = this.get(id);
    if (!t || t.profileId !== profileId) throw new UserError('找不到這個任務，可能已經刪除了');
    this.tasks = this.tasks.filter((x) => x !== t);
    this.save_();
    return t;
  }

  /** 暫停 / 繼續（重複的任務）：繼續時從現在重算下一次 */
  setPaused(id: string, profileId: string, paused: boolean): Task {
    const t = this.get(id);
    if (!t || t.profileId !== profileId || t.status !== 'pending')
      throw new UserError('找不到這個任務，可能已經刪除了');
    t.paused = paused || undefined;
    if (!paused) t.next = this.nextOf(t.trigger);
    t.updatedAt = new Date(this.now()).toISOString();
    this.save_();
    return t;
  }

  /** 重複的任務到點了：算下一次（從現在之後） */
  advance(id: string): void {
    const t = this.get(id);
    if (!t) return;
    t.next = this.nextOf(t.trigger);
    this.save_();
  }

  /** 記一次執行（新的在前，最多留 TASK_RUNS_KEEP 次）；回傳那一筆，執行中之後再改狀態 */
  addRun(id: string, run: TaskRun): void {
    const t = this.get(id);
    if (!t) return;
    t.runs = [run, ...(t.runs ?? [])].slice(0, TASK_RUNS_KEEP);
    this.save_();
  }

  /** 改某一次執行的狀態（用開始時間找那一筆） */
  updateRun(id: string, at: string, patch: Partial<TaskRun>): void {
    const r = this.get(id)?.runs?.find((x) => x.at === at);
    if (!r) return;
    Object.assign(r, patch);
    this.save_();
  }

  /** 全部的任務（全部個人檔案；啟動時找上次沒做完的執行） */
  listAll(): readonly Task[] {
    return this.tasks;
  }

  get(id: string): Task | undefined {
    return this.tasks.find((t) => t.id === id);
  }

  /** 等待中、有時間要計的（全部個人檔案；照時間排）：單次看設定的時間、重複看下一次；手動和暫停不算 */
  pending(): Task[] {
    return this.tasks
      .filter((t) => t.status === 'pending' && dueAt(t))
      .sort((a, b) => dueAt(a)!.localeCompare(dueAt(b)!));
  }

  /** 這個個人檔案的錯過和等待中（設定頁「任務」：錯過的在前面，接著有時間的照時間，手動和暫停的在最後） */
  listFor(profileId: string): Task[] {
    const mine = this.tasks.filter((t) => t.profileId === profileId);
    const key = (t: Task) => dueAt(t) ?? '~';
    const by = (s: Task['status']) => mine.filter((t) => t.status === s).sort((a, b) => key(a).localeCompare(key(b)));
    return [...by('missed'), ...by('pending')];
  }

  private nextOf(trigger: TaskTrigger): string | null {
    return nextRun(trigger, new Date(this.now()))?.toISOString() ?? null;
  }

  /** 有錯過任務的個人檔案（選單的紅點） */
  profilesWithMissed(): Set<string> {
    return new Set(this.tasks.filter((t) => t.status === 'missed').map((t) => t.profileId));
  }

  setStatus(ids: string[], status: Task['status']): void {
    if (!ids.length) return;
    const iso = new Date(this.now()).toISOString();
    for (const t of this.tasks)
      if (ids.includes(t.id)) {
        t.status = status;
        t.updatedAt = iso;
      }
    this.save_();
  }

  /** 取消等待中的，或對錯過的按「知道了」；指定個人檔案時只能動自己的 */
  cancel(id: string, profileId?: string): Task {
    const t = this.get(id);
    if (!t || (profileId && t.profileId !== profileId) || (t.status !== 'pending' && t.status !== 'missed'))
      throw new UserError('找不到這個提醒，可能已經提醒過或取消了');
    this.setStatus([id], 'cancelled');
    return t;
  }

  /** 刪除個人檔案時：它的任務全部刪掉（10 §5.3） */
  removeProfile(profileId: string): number {
    const n = this.tasks.length;
    this.tasks = this.tasks.filter((t) => t.profileId !== profileId);
    if (this.tasks.length !== n) this.save_();
    return n - this.tasks.length;
  }

  /** 已提醒、已取消超過 30 天的刪掉，檔案不會一直變大 */
  private prune(): void {
    const limit = this.now() - TASK_KEEP_DAYS * DAY;
    const n = this.tasks.length;
    this.tasks = this.tasks.filter(
      (t) => t.status === 'pending' || t.status === 'missed' || new Date(t.updatedAt).getTime() >= limit,
    );
    if (this.tasks.length !== n) this.save_();
  }

  private save_(): void {
    writeJson(this.file, { tasks: this.tasks });
  }
}

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;
/** 什麼時候：檢查格式，時間統一成 HH:mm（錯誤訊息給畫面和模型看） */
function cleanTrigger(t: TaskTrigger | undefined, now: number): TaskTrigger {
  const time = (v: unknown) => {
    const m = TIME.exec(String(v ?? '').trim());
    if (!m) throw new UserError('時間格式不正確，請用 16:00 這樣的格式');
    return `${m[1]!.padStart(2, '0')}:${m[2]}`;
  };
  switch (t?.kind) {
    case 'once': {
      const d = new Date(String(t.at ?? ''));
      if (Number.isNaN(d.getTime()))
        throw new UserError('時間格式不正確，請用 2026-11-28T17:00 這樣的格式（本地時間，可以加時區）');
      if (d.getTime() <= now) throw new UserError(`這個時間已經過了：${fmtTaskTime(d)}，請確認日期和時間`);
      return { kind: 'once', at: d.toISOString() };
    }
    case 'daily':
    case 'weekdays':
      return { kind: t.kind, time: time(t.time) };
    case 'weekly': {
      const days = [...new Set((Array.isArray(t.days) ? t.days : []).map(Number))].filter(
        (d) => Number.isInteger(d) && d >= 0 && d <= 6,
      );
      if (!days.length) throw new UserError('每週要選至少一天');
      return { kind: 'weekly', time: time(t.time), days: days.sort((a, b) => a - b) };
    }
    case 'monthly': {
      const day = Number(t.day);
      if (!Number.isInteger(day) || day < 1 || day > 31) throw new UserError('每月的日期要是 1～31');
      return { kind: 'monthly', time: time(t.time), day };
    }
    case 'manual':
      return { kind: 'manual' };
    default:
      throw new UserError('請選什麼時候：單次、每天、工作日、每週、每月或手動');
  }
}

/** 做什麼：只提醒（內容）或讓助理做事（指令，可以指定 Skill 和欄位） */
function cleanAction(a: TaskAction | undefined): TaskAction {
  if (a?.kind === 'remind') {
    const text = String(a.text ?? '').trim();
    if (!text) throw new UserError('提醒內容不能空白');
    if (text.length > TASK_TEXT_MAX) throw new UserError(`提醒內容最多 ${TASK_TEXT_MAX} 個字`);
    return { kind: 'remind', text };
  }
  if (a?.kind === 'run') {
    const prompt = String(a.prompt ?? '').trim();
    const id = typeof a.skill?.id === 'string' ? a.skill.id : '';
    // 指定了 Skill：指令是選填的補充說明（照 Skill 的做法做就好）
    if (!prompt && !id) throw new UserError('請填要助理做的事，或選一個 Skill');
    if (prompt.length > TASK_PROMPT_MAX)
      throw new UserError(`要助理做的事最多 ${TASK_PROMPT_MAX.toLocaleString()} 個字`);
    const values = Object.fromEntries(
      Object.entries(a.skill?.values ?? {}).filter(
        ([k, v]) => typeof k === 'string' && typeof v === 'string' && v.trim(),
      ),
    ) as Record<string, string>;
    return { kind: 'run', prompt, ...(id ? { skill: { id, ...(Object.keys(values).length ? { values } : {}) } } : {}) };
  }
  throw new UserError('請選做什麼：只提醒，或讓助理做事');
}
