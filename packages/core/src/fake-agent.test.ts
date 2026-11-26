import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatEvent } from '@projecta/shared';
import { FakeAgent } from './fake-agent.js';
import { createRouter, NO_REPLY } from './router.js';

let events: ChatEvent[];
let n: number;
const make = () => new FakeAgent((e) => events.push(e), { chunkDelayMs: 10, newId: (p) => `${p}-${++n}` });
const of = (runId: string) => events.filter((e) => e.runId === runId);
const types = (runId: string) => of(runId).map((e) => (e.type === 'state' ? `state:${e.state}` : e.type));

beforeEach(() => {
  vi.useFakeTimers();
  events = [];
  n = 0;
});
afterEach(() => vi.useRealTimers());

describe('假 Agent 的事件符合 04 的規則', () => {
  it('開頭固定、結尾固定、流水號連續', async () => {
    const a = make();
    const { runId, threadId } = a.send({ text: '你好' });
    await vi.runAllTimersAsync();
    const t = types(runId);
    expect(t.slice(0, 2)).toEqual(['start', 'state:thinking']);
    expect(t.slice(-2)).toEqual(['state:done', 'finish']);
    expect(t.filter((x) => x === 'finish')).toHaveLength(1);
    expect(of(runId).map((e) => e.seq)).toEqual(of(runId).map((_, i) => i + 1));
    expect(of(runId).every((e) => e.threadId === threadId)).toBe(true);
    expect(a.activeCount).toBe(0);
  });

  it('停止：狀態改變已停止 → 結束（原因已停止），之後不再送文字', async () => {
    const a = make();
    const { runId } = a.send({ text: '你好' });
    vi.advanceTimersByTime(35);
    expect(a.stop(runId)).toBe(true);
    const before = of(runId).length;
    await vi.runAllTimersAsync();
    // 停止後只多了結尾兩個事件，沒有再送文字
    expect(types(runId).slice(before)).toEqual(['state:stopped', 'finish']);
    const fin = of(runId).at(-1);
    expect(fin?.type === 'finish' && fin.reason).toBe('stopped');
  });

  it('同一個對話排隊：第二則先「排隊中」，第一則結束後才開始', async () => {
    const a = make();
    const r1 = a.send({ text: '第一則' });
    const r2 = a.send({ text: '第二則', threadId: r1.threadId });
    expect(types(r2.runId)).toEqual(['start', 'state:queued']);
    await vi.runAllTimersAsync();
    const t2 = types(r2.runId);
    expect(t2[2]).toBe('state:thinking');
    expect(t2.slice(-2)).toEqual(['state:done', 'finish']);
    // 第一則先結束，第二則才開始思考
    const i1 = events.findIndex((e) => e.runId === r1.runId && e.type === 'finish');
    const i2 = events.findIndex((e) => e.runId === r2.runId && e.type === 'state' && e.state === 'thinking');
    expect(i1).toBeLessThan(i2);
  });

  it('不同對話可以同時進行', async () => {
    const a = make();
    const r1 = a.send({ text: 'A' });
    const r2 = a.send({ text: 'B' });
    expect(types(r2.runId)).toEqual(['start', 'state:thinking']);
    await vi.runAllTimersAsync();
    expect(types(r1.runId).at(-1)).toBe('finish');
  });

  it('停止目前的回答時，排隊的訊息接著處理', async () => {
    const a = make();
    const r1 = a.send({ text: 'A' });
    const r2 = a.send({ text: 'B', threadId: r1.threadId });
    a.stop(r1.runId);
    await vi.runAllTimersAsync();
    expect(types(r2.runId).slice(-2)).toEqual(['state:done', 'finish']);
  });

  it('空訊息不接受', async () => {
    expect(() => make().send({ text: '  ' })).toThrow();
  });
});

describe('router', () => {
  const route = createRouter({
    ok: () => 1,
    bad: () => {
      throw new Error('壞了');
    },
    silent: () => NO_REPLY,
  });
  it('回覆帶同一個 id', async () => {
    expect(await route({ kind: 'req', id: 7, fn: 'ok' })).toEqual({ kind: 'res', id: 7, ok: true, result: 1 });
  });
  it('處理時出錯', async () => {
    expect(await route({ kind: 'req', id: 8, fn: 'bad' })).toMatchObject({
      ok: false,
      error: { code: 'failed', message: '壞了' },
    });
  });
  it('沒有這個功能', async () => {
    expect(await route({ kind: 'req', id: 9, fn: 'nope' })).toMatchObject({
      ok: false,
      error: { code: 'unknownFunction' },
    });
  });
  it('NO_REPLY 不回覆', async () => {
    expect(await route({ kind: 'req', id: 10, fn: 'silent' })).toBeNull();
  });
});
