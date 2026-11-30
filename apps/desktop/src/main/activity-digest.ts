// 電腦使用習慣：每天整理、每週整理（09 §16）
// Main 決定什麼時候整理、保留正本（當天摘要最近 14 天、長期習慣）；Agent 只呼叫模型、換掉記憶的兩段
// - 到了整理時間：整理今天到目前為止的；之後收集到的，下次整理時跟「這天稍早的摘要」合併（不會蓋掉早上的）
// - 錯過（電腦沒開、睡眠中）：開機或醒來時補整理，最多補最近 3 天，更早的統計直接刪掉（決定 ④）
// - 失敗：統計留著、狀態記下原因，下次再試；超過 3 天的照樣刪掉（決定 ⑤）
// - 累積滿 5 天的摘要後，每週整理一次長期習慣（決定 ①）
import path from 'node:path';
import fs from 'node:fs';
import { addRecent, compressDay, HABITS_MAX, type ActivitySettings, type LlmConfig } from '@projecta/shared';
import type { Logger } from '@projecta/shared/node';
import { dayOf, type ActivityCollector } from './activity.js';
import { readJson, writeJson } from './store/json-file.js';

/** 最多補整理幾天 */
export const CATCH_UP_DAYS = 3;
/** 當天摘要留幾天（每週整理用） */
export const KEEP_SUMMARIES = 14;
/** 滿幾天的摘要才整理長期習慣 */
export const WEEKLY_MIN_DAYS = 5;
/** 最多等多久重算一次（跟任務的排程一樣：setTimeout 有上限、也跟得上系統改時間） */
export const MAX_WAIT = 60_000;

export interface DigestState {
  summaries: { day: string; text: string }[];
  habits: string[];
  /** 上次整理長期習慣（日期） */
  lastWeekly?: string;
  /** 上次每天整理的時間（毫秒） */
  lastDaily?: number;
  /** 上次成功 / 失敗（設定頁狀態列） */
  lastOk?: number;
  lastError?: { at: number; message: string };
}

export interface DigestDeps {
  dir: string;
  collector: Pick<ActivityCollector, 'days' | 'readDay' | 'deleteDay' | 'flush'>;
  settings: () => ActivitySettings | undefined;
  /** 那個個人檔案的模型（沒設定會丟錯） */
  llm: (profileId: string) => LlmConfig;
  summarize: (llm: LlmConfig, kind: 'day' | 'week', input: string) => Promise<string>;
  writeMemory: (resourceId: string, habits: string[], recent: string[]) => Promise<void>;
  log: Logger;
  now?: () => number;
  /** 狀態改變（設定頁重讀） */
  onChange?: () => void;
}

/** 某一天的整理時間（本地時間） */
export function timeOn(day: string, hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  const d = new Date(`${day}T00:00:00`);
  d.setHours(h ?? 18, m ?? 0, 0, 0);
  return d.getTime();
}
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00`);
  d.setDate(d.getDate() + n);
  return dayOf(d.getTime());
};

export class ActivityDigest {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;

  constructor(private readonly d: DigestDeps) {}

  private now(): number {
    return this.d.now?.() ?? Date.now();
  }
  private get file(): string {
    return path.join(this.d.dir, 'state.json');
  }
  state(): DigestState {
    return readJson<DigestState>(this.file, { summaries: [], habits: [] });
  }
  private save(s: DigestState): void {
    writeJson(this.file, s);
    this.d.onChange?.();
  }

  /** 現在該不該整理：到了今天的整理時間還沒整理；或昨天的整理時間錯過了、還有前幾天的統計 */
  isDue(now = this.now()): boolean {
    const a = this.d.settings();
    if (!a?.enabled) return false;
    const today = dayOf(now);
    const last = this.state().lastDaily ?? 0;
    if (now >= timeOn(today, a.time) && last < timeOn(today, a.time)) return true;
    return last < timeOn(addDays(today, -1), a.time) && this.d.collector.days().some((d) => d < today);
  }

  /** 整理一次（排程呼叫；同時只跑一個） */
  run(): Promise<void> {
    this.running ??= this.doRun().finally(() => (this.running = null));
    return this.running;
  }

  private async doRun(): Promise<void> {
    const a = this.d.settings();
    if (!a?.enabled) return;
    const now = this.now();
    const today = dayOf(now);
    this.d.collector.flush();
    // 超過 3 天的統計直接刪掉（決定 ④⑤）
    const oldest = addDays(today, -(CATCH_UP_DAYS - 1));
    for (const day of this.d.collector.days()) if (day < oldest) this.d.collector.deleteDay(day);
    const targets = this.d.collector.days().filter((day) => day < today || now >= timeOn(today, a.time));
    const s = this.state();
    const fail = (message: string) => {
      this.d.log.warn('電腦使用習慣整理失敗'); // 不記原因的細節（可能有標題）
      this.save({ ...s, lastDaily: now, lastError: { at: now, message } });
    };
    let llm: LlmConfig;
    try {
      llm = this.d.llm(a.profileId);
    } catch (e) {
      return fail((e as Error).message);
    }
    let changed = false;
    try {
      for (const day of targets) {
        const stats = this.d.collector.readDay(day);
        if (!stats.items.length) {
          this.d.collector.deleteDay(day);
          continue;
        }
        const earlier = s.summaries.find((x) => x.day === day)?.text;
        const input = compressDay(stats) + (earlier ? `\n\n這天稍早已經整理過：${earlier}\n請寫成整天的摘要。` : '');
        const text = (await this.d.summarize(llm, 'day', input)).replace(/\s+/g, ' ').trim();
        s.summaries = [...s.summaries.filter((x) => x.day !== day), { day, text }]
          .sort((x, y) => (x.day < y.day ? -1 : 1))
          .slice(-KEEP_SUMMARIES);
        this.d.collector.deleteDay(day);
        changed = true;
      }
      // 每週一次長期習慣（決定 ①）
      if (s.summaries.length >= WEEKLY_MIN_DAYS && (!s.lastWeekly || s.lastWeekly <= addDays(today, -7))) {
        const input = s.summaries
          .slice(-7)
          .map((x) => `${x.day}：${x.text}`)
          .join('\n');
        const habits = (await this.d.summarize(llm, 'week', input))
          .split(/\r?\n/)
          .map((l) => /^\s*[-•*]\s*(.+)$/.exec(l)?.[1]?.trim())
          .filter((x): x is string => !!x)
          .slice(0, HABITS_MAX);
        if (habits.length) {
          s.habits = habits;
          s.lastWeekly = today;
          changed = true;
        }
      }
      if (changed) {
        let recent: string[] = [];
        for (const x of s.summaries) recent = addRecent(recent, x.day, x.text);
        await this.d.writeMemory(a.profileId, s.habits, recent);
      }
    } catch (e) {
      // 已經整理好的天數留著（摘要存了、統計刪了），下次從失敗的那天繼續
      return fail((e as Error).message);
    }
    this.d.log.info('電腦使用習慣整理完成', { days: targets.length });
    this.save({ ...s, lastDaily: now, lastOk: now, lastError: undefined });
  }

  /** 開始排程：每分鐘看一次該不該整理（睡眠醒來也呼叫 check） */
  start(): void {
    this.stop();
    const loop = () => {
      this.check();
      this.timer = setTimeout(loop, MAX_WAIT);
    };
    this.timer = setTimeout(loop, 5_000);
  }
  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
  check(): void {
    if (this.isDue()) void this.run().catch(() => {});
  }

  /** 關掉開關、刪除個人檔案：刪掉正本（記憶裡已經寫的留著，決定 ⑥） */
  clear(): void {
    fs.rmSync(this.file, { force: true });
    this.d.onChange?.();
  }
}
