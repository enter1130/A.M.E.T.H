// 電腦使用習慣的收集（09 §16）：假的前景視窗、暫存資料夾
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ActivityCollector, IDLE_SEC, type Foreground } from './activity.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function setup(opts: { keywords?: string[]; own?: number[] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'activity-'));
  dirs.push(dir);
  const s = { fg: null as Foreground | null, idle: 0, now: new Date('2026-11-30T09:00:00').getTime() };
  const c = new ActivityCollector({
    dir,
    read: () => s.fg,
    idleSec: () => s.idle,
    ownPids: () => new Set(opts.own ?? [999]),
    keywords: () => opts.keywords ?? [],
    now: () => s.now,
  });
  const ticks = (n: number) => {
    for (let i = 0; i < n; i++) c.tick();
  };
  return { c, s, ticks, dir };
}

describe('電腦使用習慣：收集', () => {
  it('每次讀到的前景視窗累計 3 秒；存檔後讀得到', () => {
    const { c, s, ticks } = setup();
    s.fg = { app: 'Code', title: 'mcp.ts - projectA - Visual Studio Code', pid: 1 };
    ticks(10);
    s.fg = { app: 'msedge', title: 'Notion', pid: 2 };
    ticks(2);
    c.flush();
    expect(c.readDay('2026-11-30').items).toEqual([
      { app: 'Code', title: 'mcp.ts - projectA - Visual Studio Code', sec: 30 },
      { app: 'msedge', title: 'Notion', sec: 6 },
    ]);
  });

  it('閒置、暫停、助理自己的視窗、系統視窗都不算', () => {
    const { c, s, ticks } = setup({ own: [42] });
    s.fg = { app: 'Code', title: 'a.ts', pid: 1 };
    s.idle = IDLE_SEC + 1;
    ticks(3);
    s.idle = 0;
    s.fg = { app: 'electron', title: 'projectA', pid: 42 };
    ticks(3);
    s.fg = { app: 'LockApp', title: '', pid: 3 };
    ticks(3);
    s.fg = { app: 'Code', title: 'Bash tool output (z9s1ev) - projectA - Visual Studio Code', pid: 4 };
    ticks(3);
    c.pause();
    s.fg = { app: 'Code', title: 'a.ts', pid: 1 };
    ticks(3);
    c.flush();
    const d = c.readDay('2026-11-30');
    expect(d.items).toEqual([]);
    expect(d.idleSec).toBe(9);
    c.resume();
    ticks(1);
    expect(c.today()).toEqual([{ app: 'Code', title: 'a.ts', sec: 3 }]);
  });

  it('不記錄的規則：整筆不記，只記是哪條規則擋的次數', () => {
    const { c, s, ticks } = setup({ keywords: ['薪資'] });
    s.fg = { app: 'msedge', title: 'Google - InPrivate', pid: 1 };
    ticks(2);
    s.fg = { app: 'OUTLOOK', title: '12 月薪資調整', pid: 2 };
    ticks(1);
    c.flush();
    const d = c.readDay('2026-11-30');
    expect(d.items).toEqual([]);
    expect(d.blocked).toEqual({ 無痕視窗: 2, 薪資: 1 });
    expect(JSON.stringify(d)).not.toContain('InPrivate');
  });

  it('移除：今天不再記這個視窗', () => {
    const { c, s, ticks } = setup();
    s.fg = { app: 'LINE', title: '家人群組', pid: 1 };
    ticks(2);
    c.remove('LINE', '家人群組');
    ticks(5);
    expect(c.today()).toEqual([]);
  });

  it('過了午夜換新的一天；整理完刪掉；關掉開關全部刪掉', () => {
    const { c, s, ticks } = setup();
    s.fg = { app: 'Code', title: 'a.ts', pid: 1 };
    ticks(1);
    s.now = new Date('2026-12-01T00:00:05').getTime();
    ticks(1);
    c.flush();
    expect(c.days()).toEqual(['2026-11-30', '2026-12-01']);
    c.deleteDay('2026-11-30');
    expect(c.days()).toEqual(['2026-12-01']);
    c.clearAll();
    expect(c.days()).toEqual([]);
  });
});
