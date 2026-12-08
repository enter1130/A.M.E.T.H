// 電腦使用習慣接進 App（09 §16 步驟 5）：開關、記到哪個個人檔案、關掉和刪除個人檔案時刪資料（決定 ⑥）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ActivityControl } from './activity-control.js';
import { ConfigStore } from './store/config.js';
import { SecretStore } from './store/secrets.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const crypto = {
  isAsyncEncryptionAvailable: async () => true,
  encryptStringAsync: async (s: string) => Buffer.from(s),
  decryptStringAsync: async (b: Buffer) => ({ result: b.toString(), shouldReEncrypt: false }),
};
const log = { info: () => {}, warn: () => {}, error: () => {} } as never;

function setup(read = true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'act-ctl-'));
  dirs.push(dir);
  const secrets = new SecretStore(path.join(dir, 'secrets.bin'), crypto as never);
  void secrets.load(); // 沒有機密，不用等
  const cfg = new ConfigStore(dir, secrets);
  let changes = 0;
  const ctl = new ActivityControl({
    cfg,
    log,
    userData: dir,
    read: read ? () => ({ app: 'Code', title: 'a.ts', pid: 1 }) : null,
    idleSec: () => 0,
    ownPids: () => new Set(),
    summarize: async () => '摘要',
    writeMemory: async () => {},
    onChange: () => changes++,
  });
  return { ctl, cfg, dir, changes: () => changes };
}

describe('電腦使用習慣：接進 App', () => {
  it('不是 Windows（讀不到前景視窗）：不顯示這個功能', () => {
    const { ctl } = setup(false);
    expect(ctl.info().available).toBe(false);
    expect(() => ctl.set({ enabled: true })).toThrow('這台電腦不支援');
  });

  it('打開：記到目前的個人檔案、開始收集；關掉：停止並刪掉統計', () => {
    const { ctl, cfg, dir } = setup();
    const a = ctl.set({ enabled: true });
    expect(a.settings).toMatchObject({ enabled: true, profileId: cfg.currentProfileId });
    expect(a.collecting).toBe(true);
    expect(a.profileName).toBe(cfg.currentProfile().name);
    ctl.collector!.tick();
    ctl.collector!.flush();
    expect(fs.readdirSync(path.join(dir, 'activity')).length).toBe(1);
    const b = ctl.set({ enabled: false });
    expect(b.collecting).toBe(false);
    expect(ctl.collector!.days()).toEqual([]);
    ctl.stop();
  });

  it('暫停 1 小時、恢復', () => {
    const { ctl } = setup();
    ctl.set({ enabled: true });
    expect(ctl.pause(true).pausedUntil).toBeGreaterThan(Date.now());
    expect(ctl.info().collecting).toBe(false);
    expect(ctl.pause(false).pausedUntil).toBeUndefined();
    ctl.stop();
  });

  it('在別的個人檔案打開：改記到那裡；刪除記到的個人檔案：關掉（決定 ⑥）', () => {
    const { ctl, cfg } = setup();
    const first = cfg.currentProfileId;
    ctl.set({ enabled: true });
    const second = cfg.createProfile({ name: '私人', type: 'personal', color: 'green' } as never);
    cfg.setCurrentProfile(second);
    expect(ctl.set({ enabled: true }).settings?.profileId).toBe(second);
    ctl.profileDeleted(first);
    expect(ctl.info().settings?.enabled).toBe(true);
    ctl.profileDeleted(second);
    expect(ctl.info().settings?.enabled).toBe(false);
    ctl.stop();
  });
});
