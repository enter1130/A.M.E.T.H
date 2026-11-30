// 電腦使用習慣：把收集（activity.ts）和整理（activity-digest.ts）接進 App（09 §16 步驟 5）
// 設定頁的 activity.* 都在這裡；開關、換個人檔案、關掉時刪資料（決定 ⑥）
import path from 'node:path';
import type { ActivityInfo, ActivityItem, ActivitySettings, LlmConfig } from '@projecta/shared';
import type { Logger } from '@projecta/shared/node';
import { ActivityCollector, type Foreground } from './activity.js';
import { ActivityDigest } from './activity-digest.js';
import type { ConfigStore } from './store/config.js';

export interface ActivityControlDeps {
  cfg: ConfigStore;
  log: Logger;
  userData: string;
  /** 讀前景視窗（不是 Windows 回傳 null：這個功能不顯示） */
  read: (() => Foreground | null) | null;
  idleSec: () => number;
  ownPids: () => ReadonlySet<number>;
  summarize: (llm: LlmConfig, kind: 'day' | 'week', input: string) => Promise<string>;
  writeMemory: (resourceId: string, habits: string[], recent: string[]) => Promise<void>;
  /** 狀態改變：通知設定頁重讀 */
  onChange: () => void;
}

export class ActivityControl {
  readonly collector: ActivityCollector | null;
  readonly digest: ActivityDigest | null;

  constructor(private readonly d: ActivityControlDeps) {
    const dir = path.join(d.userData, 'activity');
    const settings = () => d.cfg.getSettings().activity;
    if (!d.read) {
      this.collector = null;
      this.digest = null;
      return;
    }
    this.collector = new ActivityCollector({
      dir,
      read: d.read,
      idleSec: d.idleSec,
      ownPids: d.ownPids,
      keywords: () => settings()?.keywords ?? [],
    });
    this.digest = new ActivityDigest({
      dir,
      collector: this.collector,
      settings,
      llm: (profileId) => d.cfg.llmForChat(profileId),
      summarize: d.summarize,
      writeMemory: d.writeMemory,
      log: d.log,
      onChange: d.onChange,
    });
  }

  /** App 啟動：打開的話開始收集和排程 */
  start(): void {
    if (this.d.cfg.getSettings().activity?.enabled) this.run(true);
  }
  /** App 結束：存檔、停止 */
  stop(): void {
    this.collector?.stop();
    this.digest?.stop();
  }
  /** 睡眠醒來：看看要不要補整理 */
  resume(): void {
    this.digest?.check();
  }

  private run(on: boolean): void {
    if (on) {
      this.collector?.start();
      this.digest?.start();
    } else {
      this.digest?.stop();
      this.collector?.clearAll();
      this.digest?.clear();
    }
  }

  info(): ActivityInfo {
    const s = this.d.cfg.getSettings().activity ?? null;
    const st = this.digest?.state();
    const profile = s ? this.d.cfg.listProfiles().find((p) => p.id === s.profileId) : undefined;
    return {
      available: !!this.collector,
      settings: s,
      ...(profile ? { profileName: profile.name } : {}),
      collecting: !!s?.enabled && !!this.collector?.running && !this.collector.paused,
      ...(this.collector?.paused ? { pausedUntil: this.collector.paused } : {}),
      ...(st?.lastOk ? { lastOk: st.lastOk } : {}),
      ...(st?.lastError ? { lastError: st.lastError } : {}),
    };
  }

  /**
   * 設定頁改設定：打開時記到「目前的個人檔案」（在別的個人檔案打開就是改記到這裡）；
   * 關掉時停止收集、刪掉統計和正本（記憶裡已經寫的留著，決定 ⑥）
   */
  set(u: { enabled?: boolean; time?: string; keywords?: string[] }): ActivityInfo {
    if (!this.collector) throw new Error('這台電腦不支援');
    const before = this.d.cfg.getSettings().activity;
    const patch: Partial<ActivitySettings> = {};
    if (u.enabled !== undefined) patch.enabled = u.enabled;
    if (u.enabled) patch.profileId = this.d.cfg.currentProfileId;
    if (u.time !== undefined) patch.time = u.time;
    if (u.keywords !== undefined) patch.keywords = u.keywords;
    const after = this.d.cfg.setActivity(patch);
    if (u.enabled !== undefined && u.enabled !== before?.enabled) {
      this.run(after.enabled);
      this.d.log.info(after.enabled ? '電腦使用習慣：打開' : '電腦使用習慣：關掉');
    } else if (after.enabled && before?.profileId !== after.profileId) {
      // 改記到別的個人檔案：之前的正本不屬於新的個人檔案，重新開始（統計留著）
      this.digest?.clear();
      this.d.log.info('電腦使用習慣：改記到別的個人檔案');
    }
    this.d.onChange();
    return this.info();
  }

  today(): ActivityItem[] {
    return this.collector?.today() ?? [];
  }
  remove(app: string, title: string): void {
    this.collector?.remove(app, title);
    this.d.onChange();
  }
  pause(on: boolean): ActivityInfo {
    if (on) this.collector?.pause();
    else this.collector?.resume();
    this.d.onChange();
    return this.info();
  }

  /** 刪除個人檔案：記到它的話就關掉（決定 ⑥） */
  profileDeleted(profileId: string): void {
    const s = this.d.cfg.getSettings().activity;
    if (s?.enabled && s.profileId === profileId) this.set({ enabled: false });
  }
}
