// 任務的保存和計時（07 §5、09 §9）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Task, TaskDraft } from '@projecta/shared';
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

/** 單次的提醒（名稱和提醒內容都是 text） */
const remind = (store: TaskStore, when: string, text: string, profileId = 'p', threadId: string | null = null) =>
  store.save(profileId, threadId, {
    name: text,
    trigger: { kind: 'once', at: when },
    action: { kind: 'remind', text },
  });

const setup = () => {
  const store = new TaskStore(dir, () => false);
  const fired: string[] = [];
  let changed = 0;
  const ran: string[] = [];
  const sch = new TaskScheduler(store, {
    notify: (due) => fired.push(...due.map((x) => x.text)),
    run: (t, o) => ran.push(t.name + (o.makeup ? '（補做）' : '')),
    onChanged: () => changed++,
  });
  return { store, sch, fired, ran, changed: () => changed };
};

describe('任務的保存', () => {
  it('單次的提醒：時間要是以後的、內容不能空白、要填時間；存的樣子跟其他任務一樣（有名稱）', () => {
    const { store } = setup();
    expect(() => remind(store, at(-1), '開會')).toThrow('這個時間已經過了：11/27（五）09:59');
    expect(() => remind(store, 'x', '開會')).toThrow('請填日期和時間');
    expect(() =>
      store.save('p', null, {
        name: '開會',
        trigger: { kind: 'once', at: at(5) },
        action: { kind: 'remind', text: ' ' },
      }),
    ).toThrow('請填提醒內容');
    const t = store.save('p', 't1', {
      name: ' 開會提醒 ',
      trigger: { kind: 'once', at: at(5) },
      action: { kind: 'remind', text: ' 開會 ' },
      notify: true,
      allow: ['moveFiles'],
    });
    expect(t).toMatchObject({ status: 'pending', name: '開會提醒', action: { kind: 'remind', text: '開會' } });
    // 做完通知、預先允許只有讓助理做事的有
    expect(t.notify).toBeUndefined();
    expect(t.allow).toBeUndefined();
    expect(new TaskStore(dir, () => false).pending()).toHaveLength(1);
  });

  it('刪除：自己個人檔案的不管狀態都真的刪掉；知道了：只有錯過的，移到已結束', () => {
    const { store } = setup();
    const a = remind(store, at(5), '等待中');
    const b = remind(store, at(6), '錯過');
    const c = remind(store, at(7), '結束');
    store.setStatus([b.id], 'missed');
    store.setStatus([c.id], 'ended');
    expect(() => store.remove(a.id, 'other')).toThrow('找不到這個任務，可能已經刪除了');
    expect(() => store.ack(a.id, 'p')).toThrow('找不到這個任務');
    expect(() => store.ack(b.id, 'other')).toThrow('找不到這個任務');
    store.ack(b.id, 'p');
    expect(store.get(b.id)?.status).toBe('ended');
    expect(store.profilesWithMissed().size).toBe(0);
    for (const t of [a, b, c]) store.remove(t.id, 'p');
    expect(store.listFor('p')).toEqual([]);
    expect(new TaskStore(dir, () => false).listAll()).toEqual([]);
  });

  it('清單：錯過的、等待中的（照時間）、已結束的（新的在前）', () => {
    const { store } = setup();
    const names = ['結束早', '等二', '錯過', '結束晚', '等一'];
    const [e1, , m, e2] = [1, 20, 3, 4, 10].map((min, i) => remind(store, at(min), names[i]!));
    store.setStatus([e1!.id, e2!.id], 'ended');
    store.setStatus([m!.id], 'missed');
    expect(store.listFor('p').map((t) => t.name)).toEqual(['錯過', '等一', '等二', '結束晚', '結束早']);
  });

  it('已結束的：改成之後的時間再存，回到等待中、重新計時；執行紀錄留著', () => {
    const { store, sch, fired } = setup();
    const t = remind(store, at(1), '開會');
    sch.start();
    vi.advanceTimersByTime(60_000);
    expect(store.get(t.id)).toMatchObject({ status: 'ended', runs: [{ status: 'done' }] });
    // 時間沒改：存不了
    expect(() => store.save('p', null, { name: t.name, trigger: t.trigger, action: t.action }, t.id)).toThrow(
      '這個時間已經過了',
    );
    store.save('p', null, { name: t.name, trigger: { kind: 'once', at: at(3) }, action: t.action }, t.id);
    expect(store.get(t.id)).toMatchObject({ status: 'pending', runs: [{ status: 'done' }] });
    sch.reschedule();
    vi.advanceTimersByTime(2 * 60_000);
    expect(fired).toEqual(['開會', '開會']);
  });

  it('以前存的資料：沒名稱的單次提醒補名稱（太長截短）、「已提醒」是已結束、「已取消」的拿掉、錯過的補一筆錯過的紀錄', () => {
    const long = '下午三點要跟供應商開會討論下一季的交期和價格，記得先準備好上一季的出貨紀錄';
    const old = (id: string, text: string, status: string) => ({
      id,
      profileId: 'p',
      threadId: null,
      trigger: { kind: 'once', at: at(5) },
      action: { kind: 'remind', text },
      createdAt: at(0),
      updatedAt: at(0),
      status,
    });
    fs.writeFileSync(
      path.join(dir, 'tasks.json'),
      JSON.stringify({
        tasks: [
          old('a', '開會', 'pending'),
          old('b', long, 'notified'),
          old('c', '刪掉的', 'cancelled'),
          old('d', '繳費', 'missed'),
        ],
      }),
    );
    const store = new TaskStore(dir, () => false);
    expect(store.listAll().map((t) => [t.id, t.name, t.status])).toEqual([
      ['a', '開會', 'pending'],
      ['b', long.slice(0, 20), 'ended'],
      ['d', '繳費', 'missed'],
    ]);
    expect(store.get('d')?.runs).toEqual([{ at: at(0), status: 'missed' }]);
    expect(store.get('a')?.runs).toBeUndefined();
  });

  it('刪除個人檔案：它的任務全部刪掉', () => {
    const { store } = setup();
    remind(store, at(5), 'A', 'a');
    remind(store, at(5), 'B', 'b');
    expect(store.removeProfile('b')).toBe(1);
    expect(store.pending().map((t) => t.name)).toEqual(['A']);
  });

  it('已結束超過 30 天的，下次開啟時清掉；錯過的留著', () => {
    const { store } = setup();
    const a = remind(store, at(5), '舊的');
    const b = remind(store, at(6), '錯過');
    store.setStatus([a.id], 'ended');
    store.setStatus([b.id], 'missed');
    vi.setSystemTime(T0 + 31 * 864e5);
    const again = new TaskStore(dir, () => false);
    expect(again.get(a.id)).toBeUndefined();
    expect(again.get(b.id)?.status).toBe('missed');
  });
});

describe('計時', () => {
  it('到點：變成已結束、發通知、記一筆「完成」；照時間先後', () => {
    const { store, sch, fired } = setup();
    remind(store, at(2), '第二');
    remind(store, at(1), '第一');
    sch.start();
    vi.advanceTimersByTime(60_000);
    expect(fired).toEqual(['第一']);
    vi.advanceTimersByTime(60_000);
    expect(fired).toEqual(['第一', '第二']);
    expect(store.pending()).toEqual([]);
    expect(store.listFor('p').map((t) => [t.name, t.status, t.runs?.[0]?.status])).toEqual([
      ['第二', 'ended', 'done'],
      ['第一', 'ended', 'done'],
    ]);
  });

  it('很久以後的：最多等 1 分鐘再重算（不會超過 setTimeout 的上限）', () => {
    const { store, sch, fired } = setup();
    remind(store, at(60 * 24 * 40), '40 天後');
    const spy = vi.spyOn(globalThis, 'setTimeout');
    sch.start();
    expect(spy.mock.calls.at(-1)?.[1]).toBe(MAX_WAIT);
    vi.advanceTimersByTime(MAX_WAIT * 3);
    expect(fired).toEqual([]);
  });

  it('啟動時已經過了的：錯過（不發個別通知）；有變動', () => {
    const { store } = setup();
    remind(store, at(1), '關著的時候到點');
    vi.setSystemTime(T0 + 5 * 60_000);
    const s2 = new TaskStore(dir, () => false);
    const fired: string[] = [];
    let changed = 0;
    const sch = new TaskScheduler(s2, {
      notify: (due) => fired.push(...due.map((x) => x.text)),
      onChanged: () => changed++,
    });
    const missed = sch.start();
    expect(missed.map((t) => t.name)).toEqual(['關著的時候到點']);
    expect(fired).toEqual([]);
    expect(changed).toBe(1);
    expect(s2.profilesWithMissed()).toEqual(new Set(['p']));
  });

  it('電腦睡眠中到點：醒來重算時照常通知（不是錯過）', () => {
    const { store, sch, fired } = setup();
    sch.start();
    remind(store, at(10), '睡著時到點');
    sch.reschedule();
    // 睡眠：計時器沒跑，時間直接跳過去
    vi.setSystemTime(T0 + 30 * 60_000);
    sch.reschedule();
    expect(fired).toEqual(['睡著時到點']);
    expect(store.listFor('p').map((t) => t.status)).toEqual(['ended']);
  });

  it('暫停通知：到點的先不發，恢復時一次發出；1 小時後自動恢復', () => {
    const { store, sch, fired } = setup();
    remind(store, at(1), 'A');
    remind(store, at(2), 'B');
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
    remind(store, at(4), 'D');
    sch.reschedule();
    sch.pause();
    vi.advanceTimersByTime(60_000);
    sch.holdToMissed();
    expect(store.listFor('p').map((t) => [t.name, t.status, t.runs?.[0]?.status])).toEqual([
      ['D', 'missed', 'missed'],
      ['B', 'ended', 'done'],
      ['A', 'ended', 'done'],
    ]);
    sch.resume();
    expect(fired).toEqual(['A', 'B']);

    remind(store, at(10), 'C');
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
    expect(() => store.save('p', null, { ...weekly, trigger: { kind: 'daily', time: '4 點' } })).toThrow(
      '請填時間，例如 16:00',
    );
    expect(() => store.save('p', null, { ...weekly, trigger: { kind: 'weekly', time: '16:00', days: [] } })).toThrow(
      '至少一天',
    );
    expect(() => store.save('p', null, { ...weekly, trigger: { kind: 'daily', time: '25:00' } })).toThrow('請填時間');
    expect(() => store.save('p', null, { ...weekly, trigger: { kind: 'monthly', time: '9:00', day: 0 } })).toThrow(
      '每月要選 1～31 號',
    );
    expect(() =>
      store.save('p', null, { ...weekly, trigger: { kind: 'manual' }, action: { kind: 'remind', text: 'x' } }),
    ).toThrow('手動的任務只能讓助理做事');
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
    expect(store.pending().map((t) => t.name)).toEqual(['週報', '週報']);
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
    // 只改名稱：下一次的時間不動（就算現在重算會不一樣）
    vi.setSystemTime(new Date(2026, 10, 27, 17, 0).getTime());
    expect(hm(store.save('p', null, { ...weekly, name: '週報草稿' }, t.id).next)).toBe('11/27 16:00');
    vi.setSystemTime(L0);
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

  it('手動執行（馬上執行一次、打 / 選的任務卡）：暫停中的不能執行，繼續後可以（全面檢查第一組 ①）', () => {
    const { store } = setup();
    const t = store.save('p', null, weekly);
    expect(store.runnableOf(t.id, 'p').id).toBe(t.id);
    store.setPaused(t.id, 'p', true);
    expect(() => store.runnableOf(t.id, 'p')).toThrow('這個任務已暫停，請先按繼續');
    store.setPaused(t.id, 'p', false);
    expect(store.runnableOf(t.id, 'p').id).toBe(t.id);
  });

  it('只有重複的任務可以暫停：單次、手動的擋下；之前存著的「單次＋暫停」讀檔時取消暫停，過了時間照一般規則算錯過', () => {
    const { store } = setup();
    const once = remind(store, new Date(L0 + 60_000).toISOString(), '開會');
    const manual = store.save('p', null, { ...weekly, name: '手動', trigger: { kind: 'manual' } });
    expect(() => store.setPaused(once.id, 'p', true)).toThrow('只有重複的任務可以暫停');
    expect(() => store.setPaused(manual.id, 'p', true)).toThrow('只有重複的任務可以暫停');
    const w = store.save('p', null, weekly);
    store.setPaused(w.id, 'p', true);
    // 舊資料：單次的被暫停了
    const file = path.join(dir, 'tasks.json');
    const data = JSON.parse(fs.readFileSync(file, 'utf8')) as { tasks: (Task & { paused?: boolean })[] };
    data.tasks.find((t) => t.id === once.id)!.paused = true;
    fs.writeFileSync(file, JSON.stringify(data));
    vi.setSystemTime(L0 + 5 * 60_000);
    const again = setup();
    expect(again.store.get(once.id)?.paused).toBeUndefined();
    expect(again.store.get(w.id)?.paused).toBe(true);
    expect(again.sch.start().map((t) => t.id)).toEqual([once.id]);
    expect(again.store.get(once.id)?.status).toBe('missed');
    // 暫停中的重複任務改成單次：不留暫停，到點照常
    const edited = again.store.save(
      'p',
      null,
      { ...weekly, trigger: { kind: 'once', at: new Date(L0 + 3_600_000).toISOString() } },
      w.id,
    );
    expect(edited.paused).toBeUndefined();
    expect(again.store.pending().map((t) => t.id)).toContain(w.id);

    // 執行紀錄最多留 10 筆，還沒結束的不管多舊都留著
    const k = again.store.save('p', null, weekly);
    again.store.addRun(k.id, { at: 'q', status: 'queued' });
    for (let i = 0; i < 12; i++) again.store.addRun(k.id, { at: `m${i}`, status: 'missed' });
    expect(again.store.get(k.id)?.runs).toHaveLength(11);
    expect(again.store.get(k.id)?.runs?.at(-1)).toMatchObject({ at: 'q', status: 'queued' });
  });

  it('重複的提醒在暫停通知期間到點：通知發出去才記「完成」；還沒發就結束 App 記「錯過」', () => {
    const { store, sch, fired } = setup();
    const t = store.save('p', null, {
      name: '喝水',
      trigger: { kind: 'daily', time: '10:05' },
      action: { kind: 'remind', text: '喝水' },
    });
    sch.start();
    sch.pause();
    vi.advanceTimersByTime(5 * 60_000);
    expect(fired).toEqual([]);
    expect(store.get(t.id)?.runs).toBeUndefined();
    sch.resume();
    expect(fired).toEqual(['喝水']);
    expect(store.get(t.id)?.runs?.map((r) => r.status)).toEqual(['done']);

    sch.pause();
    vi.advanceTimersByTime(24 * 60 * 60_000);
    // 暫停 1 小時後自動恢復了：隔天那次照常發
    expect(store.get(t.id)?.runs?.map((r) => r.status)).toEqual(['done', 'done']);
    sch.pause();
    vi.advanceTimersByTime(24 * 60 * 60_000 - 30 * 60_000);
    sch.pause();
    vi.advanceTimersByTime(30 * 60_000);
    sch.holdToMissed();
    expect(store.get(t.id)?.runs?.map((r) => r.status)).toEqual(['missed', 'done', 'done']);
    sch.resume();
    expect(fired).toEqual(['喝水', '喝水']);
  });

  it('自己個人檔案、等待中的任務（暫停、在對話裡執行、馬上執行共用）：別的個人檔案、已結束、刪掉的都是「找不到」', () => {
    const { store } = setup();
    const t = store.save('p', null, weekly);
    expect(store.pendingOf(t.id, 'p').id).toBe(t.id);
    expect(() => store.pendingOf(t.id, 'other')).toThrow('找不到這個任務');
    expect(() => store.setPaused(t.id, 'other', true)).toThrow('找不到這個任務');
    const r = remind(store, new Date(L0 + 60_000).toISOString(), '開會');
    store.setStatus([r.id], 'ended');
    expect(() => store.pendingOf(r.id, 'p')).toThrow('找不到這個任務');
    expect(store.mine(r.id, 'p').id).toBe(r.id);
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

  it('讓助理做事：到點交給執行（不發提醒通知），重複的算下一次；單次的到點就是已結束、不再計時', () => {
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
    expect(store.pending().map((t) => [t.name, hm(t.next)])).toEqual([['週報', '12/4 16:00']]);
  });

  it('App 沒開時錯過：讓助理做事只補做最近一次（不管錯過幾次）；提醒不補發、記一筆錯過（單次的標成錯過了，重複的跳到下一次）', () => {
    const { store } = setup();
    store.save('p', null, { ...weekly, name: '每天整理', trigger: { kind: 'daily', time: '11:00' } });
    const r = store.save('p', null, {
      name: '喝水',
      trigger: { kind: 'daily', time: '10:30' },
      action: { kind: 'remind', text: '喝水' },
    });
    remind(store, new Date(L0 + 60_000).toISOString(), '開會');
    // 關了三天
    vi.setSystemTime(new Date(2026, 10, 30, 12, 0).getTime());
    const s2 = new TaskStore(dir, () => false);
    const fired: string[] = [];
    const ran: string[] = [];
    const sch = new TaskScheduler(s2, {
      notify: (due) => fired.push(...due.map((x) => x.text)),
      run: (t, o) => ran.push(t.name + (o.makeup ? '（補做）' : '')),
      onChanged: () => {},
    });
    const missed = sch.start();
    expect(ran).toEqual(['每天整理（補做）']);
    expect(fired).toEqual([]);
    expect(missed.map((t) => [t.name, s2.get(t.id)?.status, s2.get(t.id)?.runs?.[0]?.status])).toEqual([
      ['開會', 'missed', 'missed'],
    ]);
    expect(s2.get(r.id)?.runs?.[0]?.status).toBe('missed');
    expect(s2.pending().map((t) => [t.name, hm(t.next)])).toEqual([
      ['喝水', '12/1 10:30'],
      ['每天整理', '12/1 11:00'],
    ]);
  });
});
