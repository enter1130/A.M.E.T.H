// 設定檔寫不進去時（磁碟滿了、檔案被別的程式占用）：使用者改的要整個不算數、說得出原因；已經發生的事不能中斷 App（08 §2）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskDraft } from '@projecta/shared';
import { Notifier } from '../notes.js';
import { TaskScheduler } from '../scheduler.js';
import { blockWrites } from '../selftest/block-writes.js';
import { ConfigStore } from './config.js';
import { onSaveFailed } from './json-file.js';
import { McpStore } from './mcp.js';
import { SecretStore } from './secrets.js';
import { TaskStore } from './tasks.js';

let dir: string;
const file = (n: string) => path.join(dir, n);
const text = (n: string) => fs.readFileSync(file(n), 'utf8');
const WHY = /^存不進去，/;

const open = async () => {
  const secrets = new SecretStore(file('secrets.bin'), {
    isAsyncEncryptionAvailable: async () => true,
    encryptStringAsync: async (s) => Buffer.from(s),
    decryptStringAsync: async (b) => ({ result: b.toString(), shouldReEncrypt: false }),
  });
  await secrets.load();
  return { secrets, cfg: new ConfigStore(dir, secrets), mcp: new McpStore(dir, secrets) };
};
const daily = (name: string): TaskDraft => ({
  name,
  trigger: { kind: 'daily', time: '09:00' },
  action: { kind: 'remind', text: name },
});

let failed: string[];
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'write-fail-'));
  failed = [];
  onSaveFailed((f) => failed.push(path.basename(f)));
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('使用者改的存不進去：記憶體也不算數，原因是中文、沒有路徑', () => {
  it('一般設定、個人檔案：值回到原本的，之後存別的不會把它帶進去', async () => {
    const { cfg } = await open();
    cfg.setMaxSteps(20);
    const id = cfg.currentProfile().id;
    const changed = vi.fn();
    await Promise.resolve();
    cfg.onChanged = changed;
    const un = [blockWrites(file('settings.json')), blockWrites(file('profiles.json'))];
    expect(() => cfg.setMaxSteps(30)).toThrow(WHY);
    expect(() => cfg.setMaxSteps(30)).not.toThrow(dir);
    expect(() => cfg.setAppearance('dark')).toThrow(WHY);
    expect(() => cfg.updateProfile({ id, nickname: '小華' })).toThrow(WHY);
    expect(() => cfg.createProfile({ name: '工作', type: 'work', color: 'green' })).toThrow(WHY);
    expect(cfg.getSettings()).toMatchObject({ maxSteps: 20, appearance: 'system' });
    expect(cfg.currentProfile().nickname).toBe('');
    expect(cfg.listProfiles()).toHaveLength(1);
    await Promise.resolve();
    expect(changed).not.toHaveBeenCalled();
    un.forEach((f) => f());
    cfg.setLaunchAtLogin(true);
    expect(JSON.parse(text('settings.json'))).toMatchObject({ maxSteps: 20, appearance: 'system' });
    expect(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp'))).toEqual([]);
  });

  it('一次改好幾欄、有一欄不合格：前面的也不改', async () => {
    const { cfg } = await open();
    const id = cfg.currentProfile().id;
    expect(() => cfg.updateProfile({ id, name: '新名字', persona: 'x'.repeat(2001) })).toThrow('2,000');
    expect(cfg.currentProfile().name).toBe('我的');
  });

  it('提供者：換種類存不進去，Key、種類、個人檔案的模型都照舊', async () => {
    const { cfg } = await open();
    const id = await cfg.saveProvider({ kind: 'anthropic', name: 'A', key: 'old' });
    cfg.setModel({ providerId: id, model: 'm', vision: false, reasoning: false });
    for (const f of ['providers.json', 'profiles.json']) {
      const un = blockWrites(file(f));
      await expect(cfg.saveProvider({ id, kind: 'openai', name: 'A', key: 'new' })).rejects.toThrow(WHY);
      un();
      expect(cfg.listProviders()[0]).toMatchObject({ kind: 'anthropic', hasKey: true, usedBy: ['我的'] });
      expect(cfg.llmForTest({ id, kind: 'anthropic' }).apiKey).toBe('old');
    }
    const un = blockWrites(file('providers.json'));
    cfg.updateProfile({ id: cfg.currentProfile().id, nickname: 'n' });
    await expect(cfg.saveProvider({ kind: 'openai', name: 'B', key: 'k' })).rejects.toThrow(WHY);
    un();
    expect(Object.keys(JSON.parse(text('secrets.bin')) as object)).toHaveLength(1);
    const again = await open();
    expect(again.cfg.llmForTest({ id, kind: 'anthropic' }).apiKey).toBe('old');
  });

  it('MCP：修改、權限、刪除存不進去，機密和設定都照舊；貼上好幾個時一個都不留', async () => {
    const { mcp, secrets } = await open();
    const id = await mcp.save({ name: 'G', type: 'local', command: 'npx', secrets: { T: 'old' } });
    const un = blockWrites(file('mcp.json'));
    await expect(
      mcp.save({ id, name: 'G2', type: 'local', command: 'npx', auth: 'key', secrets: { T: 'new' } }),
    ).rejects.toThrow(WHY);
    expect(() => mcp.setPermission(id, 'echo', 'allow')).toThrow(WHY);
    expect(() => mcp.delete(id)).toThrow(WHY);
    await expect(mcp.addMany([{ name: 'X', type: 'local', command: 'npx', secrets: { K: 'v' } }])).rejects.toThrow(
      '都沒有新增',
    );
    un();
    expect(mcp.list()).toMatchObject([{ id, name: 'G', permissions: {} }]);
    expect(mcp.configs([id])[0]).toMatchObject({ env: { T: 'old' } });
    expect(secrets.has(`mcp:${id}:secrets`)).toBe(true);
    expect(Object.keys(JSON.parse(text('secrets.bin')) as object)).toHaveLength(1);
  });

  it('機密檔寫不進去：不算有 Key', async () => {
    const { cfg, secrets } = await open();
    await secrets.set('a', '1');
    const un = blockWrites(file('secrets.bin'));
    await expect(cfg.saveProvider({ kind: 'anthropic', name: 'A', key: 'k' })).rejects.toThrow(WHY);
    expect(() => secrets.delete('a')).toThrow(WHY);
    un();
    expect(cfg.listProviders()).toEqual([]);
    expect(secrets.get('a')).toBe('1');
    await secrets.set('b', '2');
    expect(Object.keys(JSON.parse(text('secrets.bin')) as object)).toEqual(['a', 'b']);
  });

  it('任務：新增、暫停、刪除存不進去就照舊', () => {
    const s = new TaskStore(dir, () => false);
    const t = s.save('p', null, daily('A'));
    const un = blockWrites(file('tasks.json'));
    expect(() => s.save('p', null, daily('B'))).toThrow(WHY);
    expect(() => s.setPaused(t.id, 'p', true)).toThrow(WHY);
    expect(() => s.remove(t.id, 'p')).toThrow(WHY);
    un();
    expect(s.listAll()).toMatchObject([{ name: 'A' }]);
    expect(s.get(t.id)?.paused).toBeUndefined();
  });
});

describe('已經發生的事存不進去：照樣做完、記一筆，下次存檔一起寫', () => {
  it('提醒到點：照樣通知、排下一次，不會停掉計時', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-23T08:59:00+08:00'));
    const s = new TaskStore(dir, () => false);
    const t = s.save('p', null, daily('喝水'));
    const fired: string[] = [];
    const sch = new TaskScheduler(s, { notify: (d) => fired.push(...d.map((x) => x.text)), onChanged: () => {} });
    sch.start();
    const un = blockWrites(file('tasks.json'));
    vi.advanceTimersByTime(2 * 60_000);
    expect(fired).toEqual(['喝水']);
    expect(failed).toEqual(['tasks.json']);
    vi.advanceTimersByTime(24 * 3600_000);
    expect(fired).toEqual(['喝水', '喝水']);
    un();
    s.addRun(t.id, { at: new Date().toISOString(), status: 'done' });
    expect(new TaskStore(dir, () => false).get(t.id)?.next).toBe(s.get(t.id)?.next);
    sch.stop();
  });

  it('暫停通知：照樣暫停、時間到恢復並發出', () => {
    vi.useFakeTimers();
    const shown: string[] = [];
    const n = new Notifier({
      userData: dir,
      show: (x) => shown.push(x.title),
      onShown: () => {},
      onPauseChanged: () => {},
    });
    const un = blockWrites(file('notes-paused.json'));
    n.pause(60_000);
    n.post({ title: 'A', body: '', open: { kind: 'main' } });
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(61_000);
    expect(shown).toEqual(['A']);
    expect(failed.length).toBeGreaterThan(0);
    un();
  });

  it('視窗、懸浮球的位置：記著、不丟錯', async () => {
    const { cfg } = await open();
    const un = blockWrites(file('settings.json'));
    cfg.setBall({ position: { x: 5, y: 6 } });
    un();
    expect(cfg.getSettings().ballPosition).toEqual({ x: 5, y: 6 });
    expect(failed).toEqual(['settings.json']);
  });
});
