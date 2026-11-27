// 任務（07 §5）：Main 保存在 tasks.json；第一版只有提醒（單次定時＋只提醒）
import path from 'node:path';
import { fmtTaskTime, TASK_KEEP_DAYS, TASK_TEXT_MAX, type Task } from '@projecta/shared';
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
  create(c: CreateTask): Task {
    const text = String(c.text ?? '').trim();
    if (!text) throw new UserError('提醒內容不能空白');
    if (text.length > TASK_TEXT_MAX) throw new UserError(`提醒內容最多 ${TASK_TEXT_MAX} 個字`);
    const t = new Date(String(c.at ?? ''));
    if (Number.isNaN(t.getTime()))
      throw new UserError('時間格式不正確，請用 2026-11-28T17:00 這樣的格式（本地時間，可以加時區）');
    if (t.getTime() <= this.now()) throw new UserError(`這個時間已經過了：${fmtTaskTime(t)}，請確認日期和時間`);
    const iso = new Date(this.now()).toISOString();
    const task: Task = {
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
    this.save();
    return task;
  }

  get(id: string): Task | undefined {
    return this.tasks.find((t) => t.id === id);
  }

  /** 等待中的（全部個人檔案；照時間排） */
  pending(): Task[] {
    return this.tasks.filter((t) => t.status === 'pending').sort((a, b) => a.trigger.at.localeCompare(b.trigger.at));
  }

  /** 這個個人檔案的錯過和等待中（設定頁「任務」：錯過的在前面） */
  listFor(profileId: string): Task[] {
    const mine = this.tasks.filter((t) => t.profileId === profileId);
    const by = (s: Task['status']) =>
      mine.filter((t) => t.status === s).sort((a, b) => a.trigger.at.localeCompare(b.trigger.at));
    return [...by('missed'), ...by('pending')];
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
    this.save();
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
    if (this.tasks.length !== n) this.save();
    return n - this.tasks.length;
  }

  /** 已提醒、已取消超過 30 天的刪掉，檔案不會一直變大 */
  private prune(): void {
    const limit = this.now() - TASK_KEEP_DAYS * DAY;
    const n = this.tasks.length;
    this.tasks = this.tasks.filter(
      (t) => t.status === 'pending' || t.status === 'missed' || new Date(t.updatedAt).getTime() >= limit,
    );
    if (this.tasks.length !== n) this.save();
  }

  private save(): void {
    writeJson(this.file, { tasks: this.tasks });
  }
}
