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
  action: { kind: 'run', prompt: '整理這週的週報', skill: { id: 'skill-7f3a', values: { 週報的週: '12/1' } } },
  allow: ['mastra_workspace_write_file'],
  ...over,
});
const log = { info: () => {}, warn: () => {}, error: () => {} } as never;

const setup = (o: { fail?: string; ready?: boolean } = {}) => {
  const store = new TaskStore(dir);
  const started: StartTaskRun[] = [];
  const stopped: string[] = [];
  const notes: string[] = [];
  let n = 0;
  let ready = o.ready ?? true;
  /** Agent 回報的暫停中回答（09 §21） */
  const parked: SuspendedRun[] = [];
  const runner = new TaskRunner({
    store,
    start: async (s) => {
      if (o.fail) throw new Error(o.fail);
      started.push(s);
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
  it('用任務所屬個人檔案送出：欄位放在指令前面、Skill、預先允許、新對話標題「名稱（12/4）」；完成記一筆、通知寫回答的第一行', async () => {
    const { store, runner, started, notes, ev } = setup();
    const t = store.save('p2', null, draft());
    runner.enqueue(t);
    await flush();
    expect(started[0]).toMatchObject({
      profileId: 'p2',
      text: '週報的週：12/1\n整理這週的週報',
      skillId: 'skill-7f3a',
      allow: ['mastra_workspace_write_file'],
      task: { id: t.id, name: '週報', title: '週報（12/4）' },
    });
    expect(store.get(t.id)?.runs?.[0]).toMatchObject({ status: 'running', threadId: 'thread-1' });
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
    expect(started.map((s) => s.task?.name)).toEqual(['A']);
    ev('run-1', { type: 'finish', reason: 'complete' });
    await flush();
    expect(started.map((s) => s.task?.name)).toEqual(['A', 'B']);
    expect(notes).toEqual([]);
  });

  it('等你確認：通知、標「等你確認」；回覆了就繼續；從暫停的時間算 24 小時沒回應就停止並通知（09 §21）', async () => {
    const { store, runner, stopped, notes, ev, park } = setup();
    const t = store.save('p', null, draft());
    runner.enqueue(t, true);
    await flush();
    ev('run-1', { type: 'approvalRequired', toolCallId: 'c1', toolName: 'moveFiles', args: {}, reason: '搬移' });
    expect(store.get(t.id)?.runs?.[0]).toMatchObject({ status: 'waiting', makeup: true });
    expect(notes[0]).toMatch(/^任務等你確認：週報（補做）/);
    ev('run-1', { type: 'userResponded', toolCallId: 'c1', kind: 'approval', decision: 'allow' });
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
    expect(notes.at(-1)).toMatch(/^任務失敗：週報｜助理重新啟動/);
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
      '任務沒有做完：A｜App 結束時還在執行，這次沒有做完｜th-a',
      '任務沒有做完：B（補做）｜App 結束時還在執行，這次沒有做完｜th-b',
    ]);
  });

  it('等你確認中 App 重開（09 §21）：暫停的狀態還在就接回來照樣等，不算失敗；之後結束照常通知；任務卡的那次也接回', async () => {
    const { store } = setup();
    const t = store.save('p', null, draft());
    const c = store.save('p', null, draft({ name: '卡' }));
    store.addRun(t.id, { at: 'x1', threadId: 'th-t', status: 'waiting' });
    store.addRun(c.id, { at: 'x2', threadId: 'th-c', status: 'waiting', card: true });
    const again = setup({ ready: false });
    again.park('run-t', 'th-t');
    again.park('run-c', 'th-c');
    again.setReady(true);
    await again.runner.agentUp();
    await flush();
    expect(again.store.get(t.id)?.runs?.[0]?.status).toBe('waiting');
    expect(again.store.get(c.id)?.runs?.[0]?.status).toBe('waiting');
    expect(again.notes).toEqual([]);
    again.ev('run-t', { type: 'userResponded', toolCallId: 'c', kind: 'approval', decision: 'allow' });
    again.ev('run-t', { type: 'finish', reason: 'complete' });
    again.ev('run-c', { type: 'finish', reason: 'complete' });
    expect(again.store.get(t.id)?.runs?.[0]?.status).toBe('done');
    expect(again.store.get(c.id)?.runs?.[0]?.status).toBe('done');
    expect(again.notes).toEqual(['任務完成：週報｜已完成｜th-t']);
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

  it('MCP 伺服器要你填資料：通知寫「等你回答」和伺服器名稱（不是「沒有預先允許」）', async () => {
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
