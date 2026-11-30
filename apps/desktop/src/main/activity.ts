// 電腦使用習慣：收集（09 §16、提案-電腦使用習慣 §4）
// 每 3 秒讀一次前景視窗（程式名稱、標題）；閒置不算；不記錄的規則、助理自己的視窗、系統視窗不記
// 記憶體裡累計，每 10 分鐘存一次 userData/activity/<日期>.json（只有統計；不進資料庫、不進日誌）
import fs from 'node:fs';
import path from 'node:path';
import { blockRule, isNoiseTitle, isSystemApp, type ActivityDay, type ActivityItem } from '@projecta/shared';
import { readJson, writeJson } from './store/json-file.js';

export const POLL_MS = 3_000;
/** 超過這麼久沒操作就不算（秒） */
export const IDLE_SEC = 180;
export const FLUSH_MS = 10 * 60_000;
export const PAUSE_MS = 60 * 60_000;

export interface Foreground {
  app: string;
  title: string;
  /** 視窗屬於哪個程序（排除助理自己的視窗） */
  pid: number;
}

export interface CollectorDeps {
  /** activity 資料夾 */
  dir: string;
  /** 讀前景視窗（Windows：foreground.ts；測試換成假的）；讀不到回傳 null */
  read: () => Foreground | null;
  /** 系統閒置了幾秒（Electron powerMonitor.getSystemIdleTime） */
  idleSec: () => number;
  /** 助理自己的程序（Electron app.getAppMetrics） */
  ownPids: () => ReadonlySet<number>;
  /** 使用者自己加的不記錄關鍵字 */
  keywords: () => readonly string[];
  now?: () => number;
}

/** 本地時間的日期：2026-11-30 */
export const dayOf = (t: number): string => new Date(t).toLocaleDateString('sv-SE');
const keyOf = (app: string, title: string) => `${app}\t${title}`;

export class ActivityCollector {
  private pending = new Map<string, number>();
  private blocked: Record<string, number> = {};
  private idle = 0;
  private day: string;
  private pausedUntil = 0;
  private timers: ReturnType<typeof setInterval>[] = [];

  constructor(private readonly d: CollectorDeps) {
    this.day = dayOf(this.now());
  }

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }

  get running(): boolean {
    return this.timers.length > 0;
  }

  start(): void {
    if (this.running) return;
    this.day = dayOf(this.now());
    this.timers = [setInterval(() => this.tick(), POLL_MS), setInterval(() => this.flush(), FLUSH_MS)];
  }

  /** 停止（關掉開關、App 結束）：先存檔 */
  stop(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.flush();
  }

  /** 暫停 1 小時（設定頁）；回傳到什麼時候 */
  pause(ms = PAUSE_MS): number {
    this.pausedUntil = this.now() + ms;
    return this.pausedUntil;
  }
  resume(): void {
    this.pausedUntil = 0;
  }
  /** 暫停到什麼時候（沒暫停回傳 null） */
  get paused(): number | null {
    return this.pausedUntil > this.now() ? this.pausedUntil : null;
  }

  /** 讀一次前景視窗、累計時間（計時器每 3 秒呼叫；測試直接呼叫） */
  tick(): void {
    const day = dayOf(this.now());
    if (day !== this.day) {
      this.flush();
      this.day = day;
    }
    if (this.paused) return;
    const sec = POLL_MS / 1000;
    if (this.d.idleSec() > IDLE_SEC) {
      this.idle += sec;
      return;
    }
    const w = this.d.read();
    if (!w || !w.app || this.d.ownPids().has(w.pid) || isSystemApp(w.app)) return;
    const title = w.title.trim().slice(0, 200);
    if (isNoiseTitle(title)) return;
    const rule = blockRule(w.app, title, this.d.keywords());
    if (rule) {
      this.blocked[rule] = (this.blocked[rule] ?? 0) + 1;
      return;
    }
    const k = keyOf(w.app, title);
    this.pending.set(k, (this.pending.get(k) ?? 0) + sec);
  }

  private file(day: string): string {
    return path.join(this.d.dir, `${day}.json`);
  }

  /** 讀一天的統計（沒有就是空的） */
  readDay(day: string): ActivityDay {
    return readJson<ActivityDay>(this.file(day), { day, items: [], idleSec: 0, blocked: {} });
  }

  /** 記憶體裡累計的寫進今天的檔案 */
  flush(): void {
    if (!this.pending.size && !this.idle && !Object.keys(this.blocked).length) return;
    const d = this.readDay(this.day);
    const removed = new Set((d.removed ?? []).map((r) => keyOf(r.app, r.title)));
    const items = new Map(d.items.map((i) => [keyOf(i.app, i.title), i.sec]));
    for (const [k, s] of this.pending) if (!removed.has(k)) items.set(k, (items.get(k) ?? 0) + s);
    const blocked = { ...d.blocked };
    for (const [r, n] of Object.entries(this.blocked)) blocked[r] = (blocked[r] ?? 0) + n;
    writeJson(this.file(this.day), {
      ...d,
      items: [...items].map(([k, sec]): ActivityItem => ({ app: k.split('\t')[0]!, title: k.split('\t')[1]!, sec })),
      idleSec: d.idleSec + this.idle,
      blocked,
    } satisfies ActivityDay);
    this.pending = new Map();
    this.idle = 0;
    this.blocked = {};
  }

  /** 今天收集到的（設定頁「今天收集到的內容」）：存好的加上記憶體裡的，照時間排 */
  today(): ActivityItem[] {
    this.flush();
    return [...this.readDay(this.day).items].sort((a, b) => b.sec - a.sec);
  }

  /** 設定頁「移除」：今天不再記這個視窗、不送出 */
  remove(app: string, title: string): void {
    this.flush();
    const d = this.readDay(this.day);
    const k = keyOf(app, title);
    writeJson(this.file(this.day), {
      ...d,
      items: d.items.filter((i) => keyOf(i.app, i.title) !== k),
      removed: [...(d.removed ?? []).filter((r) => keyOf(r.app, r.title) !== k), { app, title }],
    } satisfies ActivityDay);
    this.pending.delete(k);
  }

  /** 有統計的日子（還沒整理的），舊的在前 */
  days(): string[] {
    if (!fs.existsSync(this.d.dir)) return [];
    return fs
      .readdirSync(this.d.dir)
      .filter((f) => /^\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .map((f) => f.slice(0, 10))
      .sort();
  }

  /** 整理完：刪掉那天的統計 */
  deleteDay(day: string): void {
    fs.rmSync(this.file(day), { force: true });
  }

  /** 關掉開關：停止並刪掉所有統計（決定 ⑥） */
  clearAll(): void {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.pending = new Map();
    this.idle = 0;
    this.blocked = {};
    for (const day of this.days()) this.deleteDay(day);
  }
}
