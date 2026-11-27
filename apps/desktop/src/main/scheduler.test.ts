// 任務的保存和計時（07 §5、09 §9）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Task } from '@projecta/shared';
import { MAX_WAIT, TaskScheduler } from './scheduler.js';
import { TaskStore } from './store/tasks.js';

let dir: string;
const T0 = new Date('2026-11-27T10:00:00+08:00').getTime();
const at = (min: number) => new Date(T0 + min * 60_000).toISOString();

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-'));
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

const setup = () => {
  const store = new TaskStore(dir);
  const fired: string[] = [];
  let changed = 0;
  const sch = new TaskScheduler(store, {
    notify: (ts: Task[]) => fired.push(...ts.map((t) => t.action.text)),
    onChanged: () => changed++,
  });
  return { store, sch, fired, changed: () => changed };
};

describe('任務的保存', () => {
  it('建立：時間要是以後的、內容不能空白、格式要對', () => {
    const { store } = setup();
    expect(() => store.create({ profileId: 'p', threadId: null, at: at(-1), text: '開會' })).toThrow('已經過了');
    expect(() => store.create({ profileId: 'p', threadId: null, at: 'x', text: '開會' })).toThrow('格式');
    expect(() => store.create({ profileId: 'p', threadId: null, at: at(5), text: ' ' })).toThrow('不能空白');
    const t = store.create({ profileId: 'p', threadId: 't1', at: at(5), text: ' 開會 ' });
    expect(t).toMatchObject({ status: 'pending', action: { kind: 'remind', text: '開會' }, trigger: { kind: 'once' } });
    expect(new TaskStore(dir).pending()).toHaveLength(1);
  });

  it('取消：只能取消自己個人檔案、等待中或錯過的', () => {
    const { store } = setup();
    const t = store.create({ profileId: 'p', threadId: null, at: at(5), text: '開會' });
    expect(() => store.cancel(t.id, 'other')).toThrow('找不到');
    store.cancel(t.id, 'p');
    expect(() => store.cancel(t.id)).toThrow('找不到');
    expect(store.listFor('p')).toEqual([]);
  });

  it('刪除個人檔案：它的任務全部刪掉', () => {
    const { store } = setup();
    store.create({ profileId: 'a', threadId: null, at: at(5), text: 'A' });
    store.create({ profileId: 'b', threadId: null, at: at(5), text: 'B' });
    expect(store.removeProfile('b')).toBe(1);
    expect(store.pending().map((t) => t.action.text)).toEqual(['A']);
  });

  it('已提醒、已取消超過 30 天的，下次開啟時清掉；錯過的留著', () => {
    const { store } = setup();
    const a = store.create({ profileId: 'p', threadId: null, at: at(5), text: '舊的' });
    const b = store.create({ profileId: 'p', threadId: null, at: at(6), text: '錯過' });
    store.setStatus([a.id], 'notified');
    store.setStatus([b.id], 'missed');
    vi.setSystemTime(T0 + 31 * 864e5);
    const again = new TaskStore(dir);
    expect(again.get(a.id)).toBeUndefined();
    expect(again.get(b.id)?.status).toBe('missed');
  });
});

describe('計時', () => {
  it('到點：標「已提醒」、發通知；照時間先後', () => {
    const { store, sch, fired } = setup();
    store.create({ profileId: 'p', threadId: null, at: at(2), text: '第二' });
    store.create({ profileId: 'p', threadId: null, at: at(1), text: '第一' });
    sch.start();
    vi.advanceTimersByTime(60_000);
    expect(fired).toEqual(['第一']);
    vi.advanceTimersByTime(60_000);
    expect(fired).toEqual(['第一', '第二']);
    expect(store.pending()).toEqual([]);
  });

  it('很久以後的：最多等 1 分鐘再重算（不會超過 setTimeout 的上限）', () => {
    const { store, sch, fired } = setup();
    store.create({ profileId: 'p', threadId: null, at: at(60 * 24 * 40), text: '40 天後' });
    const spy = vi.spyOn(globalThis, 'setTimeout');
    sch.start();
    expect(spy.mock.calls.at(-1)?.[1]).toBe(MAX_WAIT);
    vi.advanceTimersByTime(MAX_WAIT * 3);
    expect(fired).toEqual([]);
  });

  it('啟動時已經過了的：錯過（不發個別通知）；有變動', () => {
    const { store } = setup();
    store.create({ profileId: 'p', threadId: null, at: at(1), text: '關著的時候到點' });
    vi.setSystemTime(T0 + 5 * 60_000);
    const s2 = new TaskStore(dir);
    const fired: string[] = [];
    let changed = 0;
    const sch = new TaskScheduler(s2, {
      notify: (ts) => fired.push(...ts.map((t) => t.action.text)),
      onChanged: () => changed++,
    });
    const missed = sch.start();
    expect(missed.map((t) => t.action.text)).toEqual(['關著的時候到點']);
    expect(fired).toEqual([]);
    expect(changed).toBe(1);
    expect(s2.profilesWithMissed()).toEqual(new Set(['p']));
  });

  it('電腦睡眠中到點：醒來重算時照常通知（不是錯過）', () => {
    const { store, sch, fired } = setup();
    sch.start();
    store.create({ profileId: 'p', threadId: null, at: at(10), text: '睡著時到點' });
    sch.reschedule();
    // 睡眠：計時器沒跑，時間直接跳過去
    vi.setSystemTime(T0 + 30 * 60_000);
    sch.reschedule();
    expect(fired).toEqual(['睡著時到點']);
    expect(store.listFor('p')).toEqual([]);
  });

  it('暫停通知：到點的先不發，恢復時一次發出；1 小時後自動恢復', () => {
    const { store, sch, fired } = setup();
    store.create({ profileId: 'p', threadId: null, at: at(1), text: 'A' });
    store.create({ profileId: 'p', threadId: null, at: at(2), text: 'B' });
    sch.start();
    sch.pause();
    expect(sch.paused).toBe(true);
    vi.advanceTimersByTime(3 * 60_000);
    expect(fired).toEqual([]);
    expect(store.pending()).toEqual([]);
    expect(sch.pauseLeftMinutes()).toBe(57);
    sch.resume();
    expect(fired).toEqual(['A', 'B']);

    // 暫停中結束 App：還沒發的改成錯過
    store.create({ profileId: 'p', threadId: null, at: at(4), text: 'D' });
    sch.reschedule();
    sch.pause();
    vi.advanceTimersByTime(60_000);
    sch.holdToMissed();
    expect(store.listFor('p').map((t) => [t.action.text, t.status])).toEqual([['D', 'missed']]);
    sch.resume();
    expect(fired).toEqual(['A', 'B']);

    store.create({ profileId: 'p', threadId: null, at: at(10), text: 'C' });
    sch.reschedule();
    sch.pause();
    vi.advanceTimersByTime(60 * 60_000);
    expect(sch.paused).toBe(false);
    expect(fired).toEqual(['A', 'B', 'C']);
  });
});
