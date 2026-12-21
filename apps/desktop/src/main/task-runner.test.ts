// 任務執行（09 §19 步驟 3）：送出和停止用假的
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatEvent, SuspendedRun, TaskDraft } from '@projecta/shared';
import type { StartTaskRun } from './handlers.js';
import { TaskStore } from './store/tasks.js';
import { firstLine, TaskRunner, WAIT_MAX_MS } from './task-runner.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'runner-'));
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 4, 16, 0));
});
afterEach(() => vi.useRealTimers());

const draft = (over: Partial<TaskDraft> = {}): TaskDraft => ({
  name: '週報',
  trigger: { kind: 'weekly', time: '16:00', days: [5] },
  action: { kind: 'run', prompt: '整理這週的週報', skill: { id: 'skill-7f3a' } },
  allow: ['mastra_workspace_write_file'],
  ...over,
});
const log = { info: () => {}, warn: () => {}, error: () => {} } as never;

const setup = (o: { fail?: string; ready?: boolean } = {}) => {
  const store = new TaskStore(dir, () => false);
  const started: StartTaskRun[] = [];
  const stopped: string[] = [];
  const notes: string[] = [];
  let n = 0;
  let ready = o.ready ?? true;
  /** Agent 回報的暫停中回答（09 §21） */
  const parked: SuspendedRun[] = [];
  const runner = new TaskRunner({
    store,
    start: async (task, thread) => {
      if (o.fail) throw new Error(o.fail);
      started.push({ task, thread });
      n++;
      return { runId: `run-${n}`, threadId: `thread-${n}` };
    },
    stop: async (id) => stopped.push(id),
    notify: (t, b, open) => notes.push(`${t}｜${b}｜${open.threadId ?? '-'}`),
    onChanged: () => {},
    suspended: async () => parked,
    log,
    ready: () => ready,
  });
  // Agent 一開始就運作中：第一次會先對過上次留下的執行紀錄（還沒運作的，測試自己呼叫 agentUp）
  if (ready) void runner.agentUp();
  const ev = (runId: string, e: Record<string, unknown>) =>
    runner.onEvent({ runId, threadId: 'x', seq: 1, ...e } as ChatEvent);
  /** 這個回答暫停等確認中（暫停的時間＝現在） */
  const park = (runId: string, threadId: string) =>
    parked.push({
      runId,
      threadId,
      resourceId: 'p',
      toolCallId: 'c',
      toolName: 'moveFiles',
      args: {},
      reason: '搬移',
      level: 'confirm',
      suspendedAt: new Date(Date.now()).toISOString(),
    });
  return { store, runner, started, stopped, notes, ev, park, parked, setReady: (v: boolean) => (ready = v) };
};
const flush = () => vi.advanceTimersByTimeAsync(0);

describe('任務執行', () => {
  it('開新對話送出：哪個任務、新對話標題「名稱（12/4）」；完成記一筆、通知寫最後一段回答的第一行', async () => {
    const { store, runner, started, notes, ev } = setup();
    const t = store.save('p2', null, draft());
    runner.enqueue(t);
    await flush();
    expect(started[0]).toMatchObject({
      task: { id: t.id, profileId: 'p2' },
      thread: { id: t.id, name: '週報', title: '週報（12/4）' },
    });
    expect(store.get(t.id)?.runs?.[0]).toMatchObject({ status: 'running', threadId: 'thread-1' });
    // 用工具之前的開場白不算：通知寫最後一段（08A-7）
    ev('run-1', { type: 'text', text: '好的，我來整理' });
    ev('run-1', { type: 'toolCall', toolCallId: 'c1', toolName: 'readDocument', args: {} });
    ev('run-1', { type: 'text', text: '## 本週完成\n- 報價系統上線' });
    ev('run-1', { type: 'finish', reason: 'complete' });
    expect(store.get(t.id)?.runs?.[0]?.status).toBe('done');
    expect(notes).toEqual(['任務完成：週報｜本週完成｜thread-1']);
  });

  it('一次只跑一個，其他排隊；同一個任務不重複排；做完通知關掉就不通知完成', async () => {
    const { store, runner, started, notes, ev } = setup();
    const a = store.save('p', null, draft({ name: 'A', notify: false }));
    const b = store.save('p', null, draft({ name: 'B' }));
    runner.enqueue(a);
    runner.enqueue(b);
    runner.enqueue(b);
    await flush();
    expect(started.map((s) => s.task.name)).toEqual(['A']);
    ev('run-1', { type: 'finish', reason: 'complete' });
    await flush();
    expect(started.map((s) => s.task.name)).toEqual(['A', 'B']);
    expect(notes).toEqual([]);
  });

  it('排進去的結果：開始了、排著、上一次還沒結束（不排）；到點時上一次還沒結束記一筆錯過', async () => {
    const { store, runner, started, ev } = setup();
    const a = store.save('p', null, draft({ name: 'A' }));
    const b = store.save('p', null, draft({ name: 'B' }));
    await flush();
    expect(runner.enqueue(a)).toBe('started');
    expect(runner.enqueue(b)).toBe('queued');
    expect(store.get(b.id)?.runs?.map((r) => r.status)).toEqual(['queued']);
    expect(runner.enqueue(a)).toBe('busy');
    expect(runner.enqueue(b)).toBe('busy');
    await flush();
    vi.advanceTimersByTime(60_000);
    runner.due(a, false);
    runner.due(b, false);
    expect(store.get(a.id)?.runs?.map((r) => r.status)).toEqual(['missed', 'running']);
    expect(store.get(b.id)?.runs?.map((r) => r.status)).toEqual(['missed', 'queued']);
    ev('run-1', { type: 'finish', reason: 'complete' });
    await flush();
    expect(started.map((s) => s.task.name)).toEqual(['A', 'B']);
    // 結束了就可以再排
    expect(runner.enqueue(a)).toBe('queued');
  });

  it('排隊中結束 App：紀錄還在，重開後接著跑；正在跑的那次重開後記失敗並通知（跟當掉同一條路）', async () => {
    const { store, runner, started } = setup();
    const a = store.save('p', null, draft({ name: 'A' }));
    const b = store.save('p', null, draft({ name: 'B' }));
    runner.enqueue(a);
    runner.enqueue(b, true);
    await flush();
    expect(started.map((s) => s.task.name)).toEqual(['A']);
    runner.shutdown();
    expect(store.get(a.id)?.runs?.[0]?.status).toBe('running');
    expect(store.get(b.id)?.runs?.[0]).toMatchObject({ status: 'queued', makeup: true });
    const again = setup();
    await flush();
    expect(again.store.get(a.id)?.runs?.[0]?.status).toBe('failed');
    expect(again.notes).toEqual(['任務沒做完：A｜App 結束時還在執行，這次沒有做完｜thread-1']);
    expect(again.started.map((s) => s.task.name)).toEqual(['B']);
    expect(again.started[0]?.thread).toMatchObject({ makeup: true });
    expect(again.store.get(b.id)?.runs?.map((r) => r.status)).toEqual(['running']);
  });

  it('上次結束 App 時還在執行的任務，重開時要補做（Agent 還沒好就到點）：照樣排進去；舊的那次記失敗，補做的開始', async () => {
    const { store } = setup();
    const t = store.save('p', null, draft());
    store.addRun(t.id, { at: 'x1', threadId: 'th-old', status: 'running' });
    const again = setup({ ready: false });
    again.runner.due(again.store.get(t.id)!, true);
    expect(again.store.get(t.id)?.runs?.map((r) => r.status)).toEqual(['queued', 'running']);
    again.setReady(true);
    await again.runner.agentUp();
    await flush();
    expect(again.store.get(t.id)?.runs?.map((r) => r.status)).toEqual(['running', 'failed']);
    expect(again.started[0]?.thread).toMatchObject({ name: '週報', makeup: true });
    expect(again.notes).toEqual(['任務沒做完：週報｜App 結束時還在執行，這次沒有做完｜th-old']);
  });

  it('等你確認的不佔位置：下一個先開始；回覆後接著跑、各自結束；兩個都在等時各自算 24 小時', async () => {
    const { store, runner, started, stopped, notes, ev, park } = setup();
    const a = store.save('p', null, draft({ name: 'A' }));
    const b = store.save('p', null, draft({ name: 'B' }));
    const c = store.save('p', null, draft({ name: 'C' }));
    for (const t of [a, b, c]) runner.enqueue(t);
    await flush();
    park('run-1', 'thread-1');
    ev('run-1', { type: 'approvalRequired', toolCallId: 'c1', toolName: 'moveFiles', args: {}, reason: '搬移' });
    await flush();
    expect(started.map((s) => s.task.name)).toEqual(['A', 'B']);
    // A 回覆後跟 B 同時在跑：C 等它們都不在跑了才開始
    ev('run-1', { type: 'userResponded', toolCallId: 'c1', decision: 'allow' });
    ev('run-2', { type: 'finish', reason: 'complete' });
    await flush();
    expect(started).toHaveLength(2);
    ev('run-1', { type: 'finish', reason: 'complete' });
    await flush();
    expect(started.map((s) => s.task.name)).toEqual(['A', 'B', 'C']);
    expect(store.get(a.id)?.runs?.[0]?.status).toBe('done');
    expect(store.get(b.id)?.runs?.[0]?.status).toBe('done');

    // 兩個都在等：先暫停的先到期
    const d = store.save('p', null, draft({ name: 'D' }));
    park('run-3', 'thread-3');
    ev('run-3', { type: 'approvalRequired', toolCallId: 'c1', toolName: 'moveFiles', args: {}, reason: '搬移' });
    await flush();
    runner.enqueue(d);
    await flush();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    park('run-4', 'thread-4');
    ev('run-4', { type: 'approvalRequired', toolCallId: 'c1', toolName: 'moveFiles', args: {}, reason: '搬移' });
    await flush();
    await vi.advanceTimersByTimeAsync(WAIT_MAX_MS - 60 * 60_000);
    expect(stopped).toEqual(['run-3']);
    ev('run-3', { type: 'finish', reason: 'stopped' });
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(stopped).toEqual(['run-3', 'run-4']);
    expect(notes.at(-1)).toMatch(/^任務已停止：C｜24 小時沒有回應/);
  });

  it('沒做完（步數上限、被截斷、沒寫出回答）：記「沒做完」，做完通知關掉也通知，叫你打開對話按繼續', async () => {
    const { store, runner, notes, ev } = setup();
    const t = store.save('p', null, draft({ notify: false }));
    runner.enqueue(t);
    await flush();
    ev('run-1', { type: 'text', text: '做到一半' });
    ev('run-1', { type: 'finish', reason: 'stepLimit' });
    expect(store.get(t.id)?.runs?.[0]?.status).toBe('incomplete');
    expect(notes).toEqual(['任務沒做完：週報｜已達步數上限，打開對話按「繼續」｜thread-1']);
    runner.enqueue(t);
    await flush();
    ev('run-2', { type: 'finish', reason: 'noAnswer' });
    expect(notes.at(-1)).toBe('任務沒做完：週報｜回答沒有說完，打開對話按「繼續」｜thread-2');
  });

  it('Agent 當掉（先改狀態、再送收尾事件）：正在跑的只記一次失敗、通知一次；排隊的等 Agent 回來才開始', async () => {
    const { store, runner, started, notes, ev, setReady } = setup();
    const a = store.save('p', null, draft({ name: 'A' }));
    const b = store.save('p', null, draft({ name: 'B' }));
    runner.enqueue(a);
    runner.enqueue(b);
    await flush();
    setReady(false);
    runner.agentDown();
    ev('run-1', { type: 'error', category: 'internal', message: '內部錯誤', retryable: true });
    ev('run-1', { type: 'finish', reason: 'error' });
    await flush();
    expect(store.get(a.id)?.runs?.map((r) => r.status)).toEqual(['failed']);
    expect(notes).toEqual(['任務失敗：A｜助理重新啟動，這次沒有做完｜thread-1']);
    expect(store.get(b.id)?.runs?.map((r) => r.status)).toEqual(['queued']);
    expect(started).toHaveLength(1);
    setReady(true);
    void runner.agentUp();
    await flush();
    expect(started.map((s) => s.task.name)).toEqual(['A', 'B']);
  });

  it('排隊期間刪掉或暫停的任務：輪到時跳過，不開對話、不記執行、不通知，接著跑下一個（全面檢查第一組 ①）', async () => {
    const { store, runner, started, notes, ev } = setup();
    const a = store.save('p', null, draft({ name: 'A', notify: false }));
    const b = store.save('p', null, draft({ name: 'B' }));
    const c = store.save('p', null, draft({ name: 'C' }));
    const d = store.save('p', null, draft({ name: 'D', notify: false }));
    for (const t of [a, b, c, d]) runner.enqueue(t);
    await flush();
    const e = store.save('p', null, draft({ name: 'E' }));
    runner.enqueue(e);
    store.remove(b.id, 'p');
    store.setPaused(c.id, 'p', true);
    // 排隊期間改成只提醒：也不做
    store.save('p', null, draft({ name: 'E', action: { kind: 'remind', text: '記得' } }), e.id);
    ev('run-1', { type: 'finish', reason: 'complete' });
    await flush();
    ev('run-2', { type: 'finish', reason: 'complete' });
    await flush();
    expect(started.map((s) => s.task.name)).toEqual(['A', 'D']);
    expect(store.get(c.id)?.runs).toBeUndefined();
    expect(store.get(e.id)?.runs).toBeUndefined();
    expect(notes).toEqual([]);
  });

  it('等你確認：通知、標「等你確認」；回覆了就繼續；從暫停的時間算 24 小時沒回應就停止並通知（09 §21）', async () => {
    const { store, runner, stopped, notes, ev, park } = setup();
    const t = store.save('p', null, draft());
    runner.enqueue(t, true);
    await flush();
    ev('run-1', { type: 'approvalRequired', toolCallId: 'c1', toolName: 'moveFiles', args: {}, reason: '搬移' });
    expect(store.get(t.id)?.runs?.[0]).toMatchObject({ status: 'waiting', makeup: true });
    expect(notes[0]).toMatch(/^任務等你確認：週報（補做）｜有一個操作要先問你，打開對話確認（24 小時內）｜/);
    ev('run-1', { type: 'userResponded', toolCallId: 'c1', decision: 'allow' });
    expect(store.get(t.id)?.runs?.[0]?.status).toBe('running');
    park('run-1', 'thread-1');
    ev('run-1', { type: 'approvalRequired', toolCallId: 'c2', toolName: 'moveFiles', args: {}, reason: '搬移' });
    await flush();
    await vi.advanceTimersByTimeAsync(WAIT_MAX_MS - 1_000);
    expect(stopped).toEqual([]);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(stopped).toEqual(['run-1']);
    ev('run-1', { type: 'finish', reason: 'stopped' });
    expect(store.get(t.id)?.runs?.[0]?.status).toBe('stopped');
    expect(notes.at(-1)).toMatch(/^任務已停止：週報（補做）｜24 小時沒有回應/);
  });

  it('失敗一律通知；開始不了（例如 Skill 沒有啟用）也記失敗並通知，接著跑下一個', async () => {
    const { store, runner, notes, ev } = setup();
    const t = store.save('p', null, draft({ notify: false }));
    runner.enqueue(t);
    await flush();
    ev('run-1', { type: 'error', category: 'network', message: '連不上伺服器', retryable: true });
    ev('run-1', { type: 'finish', reason: 'error' });
    expect(notes).toEqual(['任務失敗：週報｜連不上伺服器｜thread-1']);

    const s2 = setup({ fail: '這個 Skill 沒有在這個個人檔案啟用' });
    const u = s2.store.save('p', null, draft({ name: 'U' }));
    s2.runner.enqueue(u);
    await flush();
    expect(s2.store.get(u.id)?.runs?.[0]?.status).toBe('failed');
    expect(s2.notes).toEqual(['任務失敗：U｜這個 Skill 沒有在這個個人檔案啟用｜-']);
  });

  it('Agent 還沒好：先排著，運作後才跑；跑到一半 Agent 停了：標失敗並通知', async () => {
    const { store, runner, started, notes, setReady } = setup({ ready: false });
    const t = store.save('p', null, draft());
    runner.enqueue(t, true);
    await flush();
    expect(started).toEqual([]);
    setReady(true);
    runner.agentUp();
    await flush();
    expect(started).toHaveLength(1);
    runner.agentDown();
    expect(store.get(t.id)?.runs?.[0]?.status).toBe('failed');
    expect(notes.at(-1)).toMatch(/^任務失敗：週報（補做）｜助理重新啟動/); // 補做的：跟其他通知一樣加「（補做）」
  });

  it('App 啟動、Agent 第一次運作時：上次還在執行的那次記失敗並通知；做完的不動（2026-12-01 跑到一半 App 重開，一直停在執行中）', async () => {
    const { store } = setup();
    const a = store.save('p', null, draft({ name: 'A' }));
    const b = store.save('p', null, draft({ name: 'B' }));
    store.addRun(a.id, { at: 'x1', threadId: 'th-a', status: 'running' });
    store.addRun(b.id, { at: 'x2', status: 'done' });
    store.addRun(b.id, { at: 'x3', threadId: 'th-b', status: 'waiting', makeup: true });
    // App 重開：新的一套（同一個 tasks.json），Agent 第一次運作；th-b 沒有暫停中的回答（接不回來）
    const again = setup();
    await flush();
    expect(again.store.get(a.id)?.runs?.[0]?.status).toBe('failed');
    expect(again.store.get(b.id)?.runs?.map((r) => r.status)).toEqual(['failed', 'done']);
    expect(again.notes).toEqual([
      '任務沒做完：A｜App 結束時還在執行，這次沒有做完｜th-a',
      '任務沒做完：B（補做）｜App 結束時還在執行，這次沒有做完｜th-b',
    ]);
  });

  it('等你確認中 App 重開（09 §21）：暫停的狀態還在就接回來照樣等，不算失敗；之後結束照常通知；打 / 在對話裡開始的那次也一樣', async () => {
    const { store } = setup();
    const t = store.save('p', null, draft());
    const c = store.save('p', null, draft({ name: '卡' }));
    store.addRun(t.id, { at: 'x1', threadId: 'th-t', status: 'waiting' });
    store.addRun(c.id, { at: 'x2', threadId: 'th-c', status: 'waiting' });
    const again = setup({ ready: false });
    again.park('run-t', 'th-t');
    again.park('run-c', 'th-c');
    again.setReady(true);
    await again.runner.agentUp();
    await flush();
    expect(again.store.get(t.id)?.runs?.[0]?.status).toBe('waiting');
    expect(again.store.get(c.id)?.runs?.[0]?.status).toBe('waiting');
    expect(again.notes).toEqual([]);
    again.ev('run-t', { type: 'userResponded', toolCallId: 'c', decision: 'allow' });
    again.ev('run-t', { type: 'finish', reason: 'complete' });
    again.ev('run-c', { type: 'finish', reason: 'complete' });
    expect(again.store.get(t.id)?.runs?.[0]?.status).toBe('done');
    expect(again.store.get(c.id)?.runs?.[0]?.status).toBe('done');
    expect(again.notes).toEqual(['任務完成：週報｜已完成｜th-t', '任務完成：卡｜已完成｜th-c']);
  });

  it('打 / 選的任務（09 §19 決定 ⑤）：在對話裡馬上開始、不排隊；開始之後跟其他執行一樣（紀錄、通知、佔一個位置）', async () => {
    const { store, runner, started, notes, ev } = setup();
    const a = store.save('p', null, draft({ name: 'A' }));
    const b = store.save('p', null, draft({ name: 'B' }));
    const c = store.save('p', null, draft({ name: 'C' }));
    runner.enqueue(a);
    await flush();
    // 排隊的 A 正在跑：B 在對話裡照樣馬上開始
    expect(await runner.runHere(b, async () => ({ runId: 'run-b', threadId: 'th-chat', more: 1 }))).toEqual({
      runId: 'run-b',
      threadId: 'th-chat',
      more: 1,
    });
    expect(store.get(b.id)?.runs?.[0]).toMatchObject({ status: 'running', threadId: 'th-chat' });
    // B 還沒結束：再選一次、馬上執行一次、時間到都不重複跑
    let sent = 0;
    expect(await runner.runHere(b, async () => ({ runId: `x${++sent}`, threadId: 'th-chat' }))).toBe('busy');
    expect(sent).toBe(0);
    expect(runner.enqueue(b)).toBe('busy');
    // A 做完了，B 還在跑：排隊的 C 等 B
    ev('run-1', { type: 'finish', reason: 'complete' });
    expect(runner.enqueue(c)).toBe('queued');
    await flush();
    expect(started.map((s) => s.task.name)).toEqual(['A']);
    ev('run-b', { type: 'approvalRequired', toolCallId: 'c1', toolName: 'moveFiles', args: {}, reason: '搬移' });
    expect(store.get(b.id)?.runs?.[0]?.status).toBe('waiting');
    await flush();
    // 等你確認的不佔位置：C 開始
    expect(started.map((s) => s.task.name)).toEqual(['A', 'C']);
    ev('run-b', { type: 'userResponded', toolCallId: 'c1', decision: 'allow' });
    ev('run-b', { type: 'text', text: '搬好了' });
    ev('run-b', { type: 'finish', reason: 'complete' });
    expect(store.get(b.id)?.runs?.[0]?.status).toBe('done');
    expect(notes).toEqual([
      '任務完成：A｜已完成｜thread-1',
      expect.stringMatching(/^任務等你確認：B｜.*｜th-chat$/),
      '任務完成：B｜搬好了｜th-chat',
    ]);
  });

  it('打 / 選的任務排在那個對話前一個回答後面（例如前一個停在確認卡）：還沒輪到時不佔位置，時間到的任務照樣開始', async () => {
    const { store, runner, started, ev } = setup();
    const a = store.save('p', null, draft({ name: 'A' }));
    const b = store.save('p', null, draft({ name: 'B' }));
    await flush();
    await runner.runHere(a, async () => ({ runId: 'run-a', threadId: 'th-chat', queued: true }));
    expect(runner.enqueue(b)).toBe('started');
    await flush();
    expect(started.map((s) => s.task.name)).toEqual(['B']);
    ev('run-1', { type: 'finish', reason: 'complete' });
    // 輪到了：開始佔位置
    ev('run-a', { type: 'state', state: 'thinking' });
    const c = store.save('p', null, draft({ name: 'C' }));
    expect(runner.enqueue(c)).toBe('queued');
  });

  it('打 / 選的任務還沒輪到時助理當掉：跟正在跑的一樣記失敗並通知；App 剛開、還在對上次留下的紀錄時選的，不會被當成上次留下的', async () => {
    const { store, runner, notes } = setup();
    const a = store.save('p', null, draft({ name: 'A' }));
    await runner.runHere(a, async () => ({ runId: 'run-a', threadId: 'th-chat', queued: true }));
    runner.agentDown();
    expect(store.get(a.id)?.runs?.[0]?.status).toBe('failed');
    expect(notes).toEqual(['任務失敗：A｜助理重新啟動，這次沒有做完｜th-chat']);
  });

  it('打 / 選的任務送不出去：不記執行，錯誤照樣丟出來；位置空出來，排隊的接著跑；同一個任務可以再選', async () => {
    const { store, runner, started } = setup();
    const a = store.save('p', null, draft({ name: 'A' }));
    const b = store.save('p', null, draft({ name: 'B' }));
    let fail!: (e: Error) => void;
    const going = runner.runHere(a, () => new Promise<{ runId: string; threadId: string }>((_, no) => (fail = no)));
    // A 正在送出：排隊的 B 先等
    expect(runner.enqueue(b)).toBe('queued');
    await flush();
    expect(started).toEqual([]);
    fail(new Error('助理沒有回應'));
    await expect(going).rejects.toThrow('助理沒有回應');
    await flush();
    expect(store.get(a.id)?.runs ?? []).toEqual([]);
    expect(started.map((s) => s.task.name)).toEqual(['B']);
    expect(await runner.runHere(a, async () => ({ runId: 'run-a', threadId: 'th-a' }))).not.toBe('busy');
  });

  it('等你確認中 Agent 停了：不算失敗，照樣等（Agent 回來會接回）', async () => {
    const { store, runner, ev, notes } = setup();
    const t = store.save('p', null, draft());
    runner.enqueue(t);
    await flush();
    ev('run-1', { type: 'approvalRequired', toolCallId: 'c1', toolName: 'moveFiles', args: {}, reason: '搬移' });
    runner.agentDown();
    expect(store.get(t.id)?.runs?.[0]?.status).toBe('waiting');
    expect(notes).toEqual([expect.stringMatching(/^任務等你確認/)]);
  });

  it('MCP 伺服器要你填資料：通知寫「等你回答」和伺服器名稱（不是「有一個操作要先問你」）', async () => {
    const { store, runner, ev, notes } = setup();
    const t = store.save('p', null, draft());
    runner.enqueue(t);
    await flush();
    ev('run-1', {
      type: 'approvalRequired',
      toolCallId: 'c1',
      toolName: 'mail_send',
      args: {},
      reason: 'Mail 需要你回答',
      level: 'input',
      input: { server: 'Mail', message: 'Send?', fields: [] },
    });
    expect(store.get(t.id)?.runs?.[0]?.status).toBe('waiting');
    expect(notes).toEqual([expect.stringMatching(/^任務等你回答：週報｜Mail 需要你回答/)]);
  });

  it('通知的第一行：拿掉 Markdown 符號、跳過空行', () => {
    expect(firstLine('\n\n## **本週完成**\n- a')).toBe('本週完成');
    expect(firstLine('1. 第一點')).toBe('第一點');
  });
});
