// 佇列和事件規則（04 §7、§8）：用一個寫死的 Runner 測，不呼叫 LLM
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatEvent } from '@projecta/shared';
import { ChatQueue, type Runner } from './chat-queue.js';

/** 每 10 毫秒送一段文字，停止時馬上結束 */
const runner: Runner<{ text: string; threadId?: string }> = ({ args, signal, out }) =>
  new Promise((resolve) => {
    const chunks = `收到：「${args.text}」。這是測試用的回答。`.match(/.{1,4}/gsu) ?? [];
    let i = 0;
    let timer: ReturnType<typeof setTimeout>;
    signal.addEventListener('abort', () => {
      clearTimeout(timer);
      resolve({ state: 'stopped', reason: 'stopped' });
    });
    const next = () => {
      if (signal.aborted) return;
      if (i < chunks.length) {
        out({ type: 'text', text: chunks[i++] ?? '' });
        timer = setTimeout(next, 10);
      } else resolve({ state: 'done', reason: 'complete' });
    };
    timer = setTimeout(next, 10);
  });

let events: ChatEvent[];
let n: number;
const make = () =>
  new ChatQueue<{ text: string; threadId?: string }>((e) => events.push(e), {
    runner,
    resumer: () => Promise.reject(new Error('這個測試沒有需要確認的工具')),
    describe: () => ({ provider: 'fake', model: 'fake-model' }),
    newId: (p) => `${p}-${++n}`,
  });
const of = (runId: string) => events.filter((e) => e.runId === runId);
const types = (runId: string) => of(runId).map((e) => (e.type === 'state' ? `state:${e.state}` : e.type));

beforeEach(() => {
  vi.useFakeTimers();
  events = [];
  n = 0;
});
afterEach(() => vi.useRealTimers());

describe('ChatQueue 的事件符合 04 的規則', () => {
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
    expect(a.stop(runId)).toBe('stopped');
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
    expect(r1.queued).toBeUndefined();
    expect(r2.queued).toBe(true);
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

  it('排隊中的取消：回傳 dropped（Main 刪掉這次複製的附件，全面檢查 08E-29）', async () => {
    const a = make();
    const r1 = a.send({ text: 'A' });
    const r2 = a.send({ text: 'B', threadId: r1.threadId });
    expect(a.stop(r2.runId)).toBe('dropped');
    expect(a.stop(r1.runId)).toBe('stopped');
    await vi.runAllTimersAsync();
    expect(a.stop(r1.runId)).toBe(false);
  });

  it('停止暫停中的回答：用它自己的設定；補的設定只給沒有設定的（App 重開後找回來的）', async () => {
    const resumed: { text: string }[] = [];
    const q = new ChatQueue<{ text: string; threadId?: string }>((e) => events.push(e), {
      runner: async () => ({ state: 'suspended', toolCallId: 'c1' }),
      resumer: async ({ args, signal }) => {
        resumed.push(args);
        expect(signal.aborted).toBe(true);
        return { state: 'stopped', reason: 'stopped' };
      },
      describe: () => ({ provider: 'fake', model: 'fake-model' }),
      newId: (p) => `${p}-${++n}`,
    });
    const r = q.send({ text: '真的設定' });
    await vi.runAllTimersAsync();
    expect(q.parkedRuns()).toMatchObject([{ runId: r.runId, toolCallId: 'c1' }]);
    // 回覆卡片：回答 ID 和工具呼叫 ID 都要對上（08C-37）
    expect(q.waitingFor(r.runId, 'c1')).toMatchObject({ runId: r.runId, toolCallId: 'c1' });
    expect(q.waitingFor(r.runId, 'c0')).toBeUndefined();
    expect(q.waitingFor('run-x', 'c1')).toBeUndefined();
    expect(q.stop(r.runId, { text: '補的設定' })).toBe('stopped');
    await vi.runAllTimersAsync();
    q.adopt({ runId: 'run-old', threadId: 'thread-old', toolCallId: 'c2' });
    expect(q.stop('run-old', { text: '補的設定' })).toBe('stopped');
    await vi.runAllTimersAsync();
    expect(resumed.map((a) => a.text)).toEqual(['真的設定', '補的設定']);
    expect(types(r.runId).slice(-2)).toEqual(['state:stopped', 'finish']);
  });
});
