// 系統通知和暫停通知（07 §5.5、UI-37 ④）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Notifier, PAUSE_MS, type Note } from './notes.js';

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'notes-'));
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-21T10:00:00+08:00'));
});
afterEach(() => vi.useRealTimers());

const note = (title: string): Note => ({ title, body: '', open: { kind: 'chat' } });

const setup = () => {
  const shown: string[] = [];
  const batches: string[][] = [];
  let changed = 0;
  const n = new Notifier({
    userData: dir,
    show: (x) => shown.push(x.title),
    onShown: (xs) => batches.push(xs.map((x) => x.title)),
    onPauseChanged: () => changed++,
  });
  return { n, shown, batches, changed: () => changed };
};

describe('通知', () => {
  it('沒暫停：馬上發；一次發的是一批', () => {
    const { n, shown, batches } = setup();
    n.start();
    n.post(note('A'), note('B'));
    n.post();
    expect(shown).toEqual(['A', 'B']);
    expect(batches).toEqual([['A', 'B']]);
  });

  it('系統匣、懸浮球右鍵選單的那一項：沒暫停時「暫停通知 1 小時」，暫停中寫剩幾分、按了恢復', () => {
    const { n } = setup();
    n.start();
    expect(n.menuItem().label).toBe('暫停通知 1 小時');
    n.menuItem().click();
    expect(n.paused).toBe(true);
    vi.advanceTimersByTime(18 * 60_000);
    expect(n.menuItem().label).toBe('恢復通知（剩 42 分）');
    n.menuItem().click();
    expect(n.paused).toBe(false);
  });

  it('暫停：所有通知先留著，恢復時一次發出；1 小時後自動恢復', () => {
    const { n, shown, batches, changed } = setup();
    n.start();
    n.pause();
    expect(n.paused).toBe(true);
    expect(changed()).toBe(2);
    n.post(note('提醒：喝水'));
    n.post(note('助理無法啟動'));
    vi.advanceTimersByTime(3 * 60_000);
    expect(shown).toEqual([]);
    expect(n.pauseLeftMinutes()).toBe(57);
    n.resume();
    expect(shown).toEqual(['提醒：喝水', '助理無法啟動']);
    expect(batches).toEqual([['提醒：喝水', '助理無法啟動']]);
    expect(n.paused).toBe(false);

    n.pause();
    n.post(note('C'));
    vi.advanceTimersByTime(PAUSE_MS);
    expect(n.paused).toBe(false);
    expect(shown.at(-1)).toBe('C');
  });

  it('暫停中結束 App：再開還在暫停、留著的還在，時間到才發；時間已經過了才開，開的時候發', () => {
    const a = setup();
    a.n.start();
    a.n.pause();
    a.n.post(note('A'));
    a.n.stop();

    vi.advanceTimersByTime(10 * 60_000);
    const b = setup();
    b.n.start();
    expect(b.n.paused).toBe(true);
    expect(b.shown).toEqual([]);
    vi.advanceTimersByTime(50 * 60_000);
    expect(b.shown).toEqual(['A']);
    b.n.stop();

    const c = setup();
    c.n.pause();
    c.n.post(note('B'));
    c.n.stop();
    vi.advanceTimersByTime(2 * PAUSE_MS);
    const d = setup();
    d.n.start();
    expect(d.shown).toEqual(['B']);
    // 發過的不會再發
    const e = setup();
    e.n.start();
    expect(e.shown).toEqual([]);
  });

  it('存檔壞了：當作沒暫停', () => {
    fs.writeFileSync(path.join(dir, 'notes-paused.json'), '{壞');
    const { n, shown } = setup();
    n.start();
    expect(n.paused).toBe(false);
    n.post(note('A'));
    expect(shown).toEqual(['A']);
  });
});
