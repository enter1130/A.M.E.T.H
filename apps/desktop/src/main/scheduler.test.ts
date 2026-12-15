// 任務的保存和計時（07 §5、09 §9）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { taskName, type Task, type TaskDraft } from '@projecta/shared';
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
  const store = new TaskStore(dir, () => false);
  const fired: string[] = [];
  let changed = 0;
  const ran: string[] = [];
  const sch = new TaskScheduler(store, {
    notify: (ts: Task[]) => fired.push(...ts.map((t) => taskName(t))),
    run: (t, o) => ran.push(taskName(t) + (o.makeup ? '（補做）' : '')),
    onChanged: () => changed++,
  });
  return { store, sch, fired, ran, changed: () => changed };
};

describe('任務的保存', () => {
  it('建立：時間要是以後的、內容不能空白、格式要對', () => {
    const { store } = setup();
    expect(() => store.create({ profileId: 'p', threadId: null, at: at(-1), text: '開會' })).toThrow('已經過了');
    expect(() => store.create({ profileId: 'p', threadId: null, at: 'x', text: '開會' })).toThrow('格式');
    expect(() => store.create({ profileId: 'p', threadId: null, at: at(5), text: ' ' })).toThrow('不能空白');
    const t = store.create({ profileId: 'p', threadId: 't1', at: at(5), text: ' 開會 ' });
    expect(t).toMatchObject({ status: 'pending', action: { kind: 'remind', text: '開會' }, trigger: { kind: 'once' } });
    expect(new TaskStore(dir, () => false).pending()).toHaveLength(1);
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
    expect(store.pending().map((t) => taskName(t))).toEqual(['A']);
  });

  it('已提醒、已取消超過 30 天的，下次開啟時清掉；錯過的留著', () => {
    const { store } = setup();
    const a = store.create({ profileId: 'p', threadId: null, at: at(5), text: '舊的' });
    const b = store.create({ profileId: 'p', threadId: null, at: at(6), text: '錯過' });
    store.setStatus([a.id], 'notified');
    store.setStatus([b.id], 'missed');
    vi.setSystemTime(T0 + 31 * 864e5);
    const again = new TaskStore(dir, () => false);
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
    const s2 = new TaskStore(dir, () => false);
    const fired: string[] = [];
    let changed = 0;
    const sch = new TaskScheduler(s2, {
      notify: (ts) => fired.push(...ts.map((t) => taskName(t))),
      onChanged: () => changed++,
    });
    const missed = sch.start();
    expect(missed.map((t) => taskName(t))).toEqual(['關著的時候到點']);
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
    expect(store.listFor('p').map((t) => [taskName(t), t.status])).toEqual([['D', 'missed']]);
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

// ---- 第二版（09 §19）：重複、手動、讓助理做事；時間用電腦時區（本地的 11/27（五）10:00 開始） ----
describe('任務（第二版）', () => {
  const L0 = new Date(2026, 10, 27, 10, 0).getTime();
  const hm = (iso?: string | null) => {
    const d = new Date(iso ?? '');
    return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  };
  const weekly: TaskDraft = {
    name: '週報',
    trigger: { kind: 'weekly', time: '16:00', days: [5] },
    action: { kind: 'run', prompt: '整理這週的週報' },
  };
  beforeEach(() => vi.setSystemTime(L0));

  it('新增：檢查內容（名稱、時間格式、每週要選一天、要做的事），算好下一次；預設做完通知', () => {
    const { store } = setup();
    expect(() => store.save('p', null, { ...weekly, name: ' ' })).toThrow('任務名稱');
    expect(() => store.save('p', null, { ...weekly, trigger: { kind: 'daily', time: '4 點' } })).toThrow('時間格式');
    expect(() => store.save('p', null, { ...weekly, trigger: { kind: 'weekly', time: '16:00', days: [] } })).toThrow(
      '至少一天',
    );
    expect(() => store.save('p', null, { ...weekly, action: { kind: 'run', prompt: '' } })).toThrow(
      '請填要助理做的事，或選一個 Skill',
    );
    const t = store.save('p', 't1', { ...weekly, trigger: { kind: 'weekly', time: '9:05', days: [5, 5] } as never });
    expect(t.trigger).toEqual({ kind: 'weekly', time: '09:05', days: [5] });
    const u = store.save('p', 't1', weekly);
    expect(hm(u.next)).toBe('11/27 16:00');
    expect(u).toMatchObject({ status: 'pending', notify: true, threadId: 't1' });
    // 手動：沒有下一次、不計時
    const m = store.save('p', null, { ...weekly, name: '整理下載', trigger: { kind: 'manual' } });
    expect(m.next).toBeNull();
    expect(store.pending().map(taskName)).toEqual(['週報', '週報']);
    // 預先允許只收清單上的（刪除是危險等級、不在清單上）：設定頁、對話卡兩條路都在這裡擋
    const a = store.save('p', null, { ...weekly, allow: ['moveFiles', 'deleteFiles', 'moveFiles', 'x'] });
    expect(a.allow).toEqual(['moveFiles']);
    // MCP 工具（09 §34）：伺服器還在、權限是「詢問」的才收（存檔的人看設定，不看連線）
    const asks = new TaskStore(dir, (id, tool) => id === 's1' && tool === 'create_issue');
    const b = asks.save('p', null, {
      ...weekly,
      allow: ['mcp:s1/create_issue', 'mcp:s1/delete_repo', 'mcp:s2/create_issue', 'mcp:s1/', 'mcp:/x', 'copyFiles'],
    });
    expect(b.allow).toEqual(['mcp:s1/create_issue', 'copyFiles']);
  });

  it('修改：保留執行紀錄和暫停；改了時間就重算下一次；別的個人檔案動不了；刪除', () => {
    const { store } = setup();
    const t = store.save('p', null, weekly);
    store.addRun(t.id, { at: 'A', status: 'done' });
    store.setPaused(t.id, 'p', true);
    expect(store.pending()).toEqual([]);
    const e = store.save('p', null, { ...weekly, trigger: { kind: 'daily', time: '11:00' } }, t.id);
    expect(e).toMatchObject({ id: t.id, paused: true, runs: [{ at: 'A' }] });
    expect(() => store.save('other', null, weekly, t.id)).toThrow('找不到');
    store.setPaused(t.id, 'p', false);
    expect(hm(store.get(t.id)?.next)).toBe('11/27 11:00');
    expect(() => store.remove(t.id, 'other')).toThrow('找不到');
    store.remove(t.id, 'p');
    expect(store.get(t.id)).toBeUndefined();
  });

  it('自己個人檔案、等待中的任務（修改、暫停、在對話裡執行、馬上執行共用）：別的個人檔案、已取消、刪掉的都是「找不到」', () => {
    const { store } = setup();
    const t = store.save('p', null, weekly);
    expect(store.pendingOf(t.id, 'p').id).toBe(t.id);
    expect(() => store.pendingOf(t.id, 'other')).toThrow('找不到這個任務');
    expect(() => store.setPaused(t.id, 'other', true)).toThrow('找不到這個任務');
    const r = store.create({ profileId: 'p', threadId: null, at: new Date(L0 + 60_000).toISOString(), text: '開會' });
    store.cancel(r.id, 'p');
    expect(() => store.pendingOf(r.id, 'p')).toThrow('找不到這個任務');
    store.remove(t.id, 'p');
    expect(() => store.pendingOf(t.id, 'p')).toThrow('找不到這個任務');
  });

  it('重複的提醒：到點發通知、記一筆、算下一次，一直是等待中', () => {
    const { store, sch, fired } = setup();
    const t = store.save('p', null, {
      name: '喝水',
      trigger: { kind: 'daily', time: '10:05' },
      action: { kind: 'remind', text: '喝水' },
    });
    sch.start();
    vi.advanceTimersByTime(5 * 60_000);
    expect(fired).toEqual(['喝水']);
    const after = store.get(t.id)!;
    expect(after.status).toBe('pending');
    expect(hm(after.next)).toBe('11/28 10:05');
    expect(after.runs?.[0]?.status).toBe('done');
  });

  it('讓助理做事：到點交給執行（不發提醒通知），重複的算下一次；單次的做完就不再計時', () => {
    const { store, sch, fired, ran } = setup();
    store.save('p', null, weekly);
    store.save('p', null, {
      ...weekly,
      name: '一次',
      trigger: { kind: 'once', at: new Date(L0 + 60_000).toISOString() },
    });
    sch.start();
    vi.advanceTimersByTime(60_000);
    expect(ran).toEqual(['一次']);
    vi.setSystemTime(new Date(2026, 10, 27, 16, 0).getTime());
    sch.reschedule();
    expect(ran).toEqual(['一次', '週報']);
    expect(fired).toEqual([]);
    expect(store.pending().map((t) => [taskName(t), hm(t.next)])).toEqual([['週報', '12/4 16:00']]);
  });

  it('App 沒開時錯過：讓助理做事只補做最近一次（不管錯過幾次）；重複的提醒不補發、記錯過；單次提醒照舊標錯過', () => {
    const { store } = setup();
    store.save('p', null, { ...weekly, name: '每天整理', trigger: { kind: 'daily', time: '11:00' } });
    const r = store.save('p', null, {
      name: '喝水',
      trigger: { kind: 'daily', time: '10:30' },
      action: { kind: 'remind', text: '喝水' },
    });
    store.create({ profileId: 'p', threadId: null, at: new Date(L0 + 60_000).toISOString(), text: '開會' });
    // 關了三天
    vi.setSystemTime(new Date(2026, 10, 30, 12, 0).getTime());
    const s2 = new TaskStore(dir, () => false);
    const fired: string[] = [];
    const ran: string[] = [];
    const sch = new TaskScheduler(s2, {
      notify: (ts) => fired.push(...ts.map(taskName)),
      run: (t, o) => ran.push(taskName(t) + (o.makeup ? '（補做）' : '')),
      onChanged: () => {},
    });
    const missed = sch.start();
    expect(ran).toEqual(['每天整理（補做）']);
    expect(fired).toEqual([]);
    expect(missed.map(taskName)).toEqual(['開會']);
    expect(s2.get(r.id)?.runs?.[0]?.status).toBe('missed');
    expect(s2.pending().map((t) => [taskName(t), hm(t.next)])).toEqual([
      ['喝水', '12/1 10:30'],
      ['每天整理', '12/1 11:00'],
    ]);
  });
});
