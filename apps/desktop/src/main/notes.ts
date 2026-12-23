// 系統通知（07 §5.5、§5.6、UI-37）：App 所有的通知都從這裡發，「暫停通知」只有這一個地方管
// - 暫停中：通知先留著，不跳，恢復時一次發出（提醒、任務、助理無法啟動…都一樣，使用者 2026-12-21 決定）
// - 暫停到幾點和留著的通知存檔：結束 App 再開還在暫停；暫停時間過了才開，開的時候發出
// - 點了到哪裡是資料（open），不是函式：存檔後再開也點得到
// - 提醒真的發出去時才算「提醒過了」（onShown），球也在這時才跳
import path from 'node:path';
import { isRecord, JsonFile, readJson } from './store/json-file.js';
import type { SettingsCat } from '@projecta/shared';

export const PAUSE_MS = 60 * 60_000;

/** 點了通知到哪裡（UI-37 ⑤）：到不了的（對話刪了）由打開的人決定退到哪裡 */
export type NoteOpen =
  /** 那段對話（沒有 threadId：對話頁） */
  | { kind: 'chat'; profileId?: string; threadId?: string }
  /** 任務頁（有 taskId：選好那一筆） */
  | { kind: 'tasks'; profileId?: string; taskId?: string }
  /** 檔案總管打開這個資料夾 */
  | { kind: 'folder'; path: string }
  /** 設定頁的那一類（API Key 要重新輸入：LLM 提供者） */
  | { kind: 'settings'; cat: SettingsCat }
  /** 只打開主視窗、停在原本那一頁（助理無法啟動：每一頁都有「重新啟動」，全面檢查） */
  | { kind: 'main' };

export interface Note {
  title: string;
  body: string;
  open: NoteOpen;
  /** 提醒：發出去時記一筆「提醒過了」、球跳（at：到點的時間） */
  reminder?: { taskId: string; threadId: string | null; profileId: string; at: string };
}

interface Saved {
  pausedUntil: number;
  held: Note[];
}

interface NotifierDeps {
  userData: string;
  /** 真的發出去（系統通知；自動測試記下來） */
  show: (n: Note) => void;
  /** 這一批發出去了（到點時一則一批、恢復時留著的一批） */
  onShown: (notes: Note[]) => void;
  /** 暫停、恢復：系統匣的提示跟著換 */
  onPauseChanged: () => void;
  now?: () => number;
}

export class Notifier {
  private readonly file: JsonFile<Saved>;
  private readonly now: () => number;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly d: NotifierDeps) {
    const file = path.join(d.userData, 'notes-paused.json');
    this.now = d.now ?? Date.now;
    const v = readJson<Saved>(file, { pausedUntil: 0, held: [] }, (x) => isRecord(x) && Array.isArray(x.held));
    this.file = new JsonFile(file, { pausedUntil: Number(v.pausedUntil) || 0, held: v.held });
  }

  private get s(): Saved {
    return this.file.data;
  }

  /** App 啟動、設定都讀好之後：還在暫停就等到時間；時間已經過了，留著的現在發 */
  start(): void {
    if (this.paused) this.arm();
    else this.resume();
  }

  get paused(): boolean {
    return this.s.pausedUntil > this.now();
  }

  /** 暫停到幾點（系統匣的提示） */
  get pausedUntil(): number {
    return this.paused ? this.s.pausedUntil : 0;
  }

  /** 暫停剩幾分鐘（系統匣「恢復通知（剩 N 分）」） */
  pauseLeftMinutes(): number {
    return Math.max(0, Math.ceil((this.s.pausedUntil - this.now()) / 60_000));
  }

  /** 系統匣、懸浮球右鍵選單的那一項（同一句、同一個做法，UI-37 ④、全面檢查）：暫停中寫剩幾分、按了恢復 */
  menuItem(): { label: string; click: () => void } {
    return this.paused
      ? { label: `恢復通知（剩 ${this.pauseLeftMinutes()} 分）`, click: () => this.resume() }
      : { label: `暫停通知 ${PAUSE_MS / 3_600_000} 小時`, click: () => this.pause() };
  }

  pause(ms = PAUSE_MS): void {
    this.file.record((d) => void (d.pausedUntil = this.now() + ms));
    this.arm();
    this.d.onPauseChanged();
  }

  /** 恢復：暫停中留著的一次發出 */
  resume(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const { held, pausedUntil } = this.s;
    if (held.length || pausedUntil) this.file.record((d) => void Object.assign(d, { pausedUntil: 0, held: [] }));
    this.deliver(held);
    this.d.onPauseChanged();
  }

  /** 發一批通知（同一次到點的提醒是一批）：暫停中先留著 */
  post(...notes: Note[]): void {
    if (!notes.length) return;
    if (!this.paused) return this.deliver(notes);
    this.file.record((d) => void d.held.push(...notes));
  }

  private deliver(notes: Note[]): void {
    if (!notes.length) return;
    for (const n of notes) this.d.show(n);
    this.d.onShown(notes);
  }

  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    // setTimeout 最多 24.8 天；暫停只有 1 小時
    this.timer = setTimeout(() => this.resume(), Math.max(0, this.s.pausedUntil - this.now()));
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
