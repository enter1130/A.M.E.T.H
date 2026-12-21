import { UserError } from '@projecta/shared';
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentStatus, ChatEvent, IpcMessage } from '@projecta/shared';
import type { Logger } from '@projecta/shared/node';
import { AgentHost, type AgentProcess } from './agent-host.js';

/** 假的 Agent 程序：可以設定要不要回心跳、要不要回覆 */
class FakeProc extends EventEmitter implements AgentProcess {
  static n = 0;
  readonly pid = ++FakeProc.n;
  alive = true;
  answerPing = true;
  sent: IpcMessage[] = [];
  postMessage(m: IpcMessage): void {
    this.sent.push(m);
    if (m.kind === 'req' && m.fn === 'sys.ping' && this.answerPing) queueMicrotask(() => this.reply(m.id, 'pong'));
  }
  reply(id: number, result: unknown): void {
    if (this.alive) this.emit('message', { kind: 'res', id, ok: true, result });
  }
  event(e: ChatEvent): void {
    this.emit('message', { kind: 'evt', event: e });
  }
  kill(): boolean {
    if (!this.alive) return false;
    this.alive = false;
    queueMicrotask(() => this.emit('exit', 1));
    return true;
  }
  crash(code = 3): void {
    this.alive = false;
    this.emit('exit', code);
  }
  lastReq(fn: string) {
    return this.sent.filter((m) => m.kind === 'req' && m.fn === fn).at(-1) as Extract<IpcMessage, { kind: 'req' }>;
  }
}

const log: Logger = { file: '', info: () => {}, warn: () => {}, error: () => {} };
let procs: FakeProc[];
let statuses: AgentStatus[];
let events: ChatEvent[];
let now: number;
const make = () => {
  const h = new AgentHost({
    fork: () => {
      const p = new FakeProc();
      procs.push(p);
      return p;
    },
    log,
    now: () => now,
  });
  h.on('status', (s) => statuses.push(s));
  h.on('event', (e) => events.push(e));
  return h;
};
const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  procs = [];
  statuses = [];
  events = [];
  now = 0;
});
afterEach(() => vi.useRealTimers());

describe('AgentHost', () => {
  it('啟動後收到心跳回覆才算運作中', async () => {
    const h = make();
    h.start();
    expect(h.status).toBe('restarting');
    await flush();
    expect(h.status).toBe('running');
  });

  it('手動重新啟動：舊的 Agent 結束前就是「重新啟動中」，請求不會送給它', async () => {
    const h = make();
    h.start();
    await flush();
    h.restart();
    expect(h.status).toBe('restarting');
    await expect(h.request('chat.send', { text: 'x' })).rejects.toMatchObject({ code: 'agentUnavailable' });
    await flush();
    expect(procs).toHaveLength(2);
    expect(h.status).toBe('running');
  });

  it('請求和回覆用 id 對應', async () => {
    const h = make();
    h.start();
    await flush();
    const p = h.request('chat.send', { text: 'hi' });
    const req = procs[0]!.lastReq('chat.send');
    procs[0]!.reply(req.id, { runId: 'r1', threadId: 't1' });
    await expect(p).resolves.toEqual({ runId: 'r1', threadId: 't1' });
  });

  it('Agent 回 rejected：轉成 UserError（使用者看得懂的原因）；其他的錯是 IpcError', async () => {
    const h = make();
    h.start();
    await flush();
    const p1 = h.request('threads.rename', {});
    const r1 = procs[0]!.lastReq('threads.rename');
    procs[0]!.emit('message', {
      kind: 'res',
      id: r1.id,
      ok: false,
      error: { code: 'rejected', message: '標題不能空白' },
    });
    const e1 = await p1.catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(UserError);
    expect(e1).toMatchObject({ message: '標題不能空白' });
    const p2 = h.request('threads.rename', {});
    const r2 = procs[0]!.lastReq('threads.rename');
    procs[0]!.emit('message', { kind: 'res', id: r2.id, ok: false, error: { code: 'failed', message: '壞了' } });
    const e2 = await p2.catch((e: unknown) => e);
    expect(e2).not.toBeInstanceOf(UserError);
    expect(e2).toMatchObject({ code: 'failed' });
  });

  it('沒回覆時 10 秒逾時：「助理沒有回應」', async () => {
    const h = make();
    h.start();
    await flush();
    const p = h.request('threads.list', { resourceId: 'p' });
    const assertion = expect(p).rejects.toMatchObject({ code: 'timeout', message: '助理沒有回應' });
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
  });

  it('providers.test 逾時是 30 秒', async () => {
    const h = make();
    h.start();
    await flush();
    let done = false;
    h.request('providers.test').catch(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(done).toBe(true);
  });

  it('chat.send 逾時也是 10 秒（排進佇列就回，附件在回答裡讀）', async () => {
    const h = make();
    h.start();
    await flush();
    const p = h.request('chat.send', { text: 'hi' });
    const assertion = expect(p).rejects.toMatchObject({ code: 'timeout' });
    await vi.advanceTimersByTimeAsync(10_000);
    await assertion;
  });

  it('當掉：等回覆的請求收到「已重新啟動」、進行中的回答由 Main 收尾、自動重啟', async () => {
    const h = make();
    h.start();
    await flush();
    const send = h.request('chat.send', { text: 'hi' });
    procs[0]!.reply(procs[0]!.lastReq('chat.send').id, { runId: 'r1', threadId: 't1' });
    await send;
    procs[0]!.event({ runId: 'r1', threadId: 't1', seq: 1, type: 'start', provider: 'fake', model: 'm' });
    procs[0]!.event({ runId: 'r1', threadId: 't1', seq: 2, type: 'state', state: 'thinking' });
    const waiting = h.request('chat.stop', { runId: 'r1' });
    const assertion = expect(waiting).rejects.toMatchObject({ code: 'agentRestarted' });
    // 收尾事件送出時狀態已經改了：聽事件的人（任務的排隊）不會在 Agent 不在時開始下一個
    const statusAtFinish: string[] = [];
    h.on('event', (e: ChatEvent) => e.type === 'finish' && statusAtFinish.push(h.status));
    procs[0]!.crash();
    await assertion;
    expect(statusAtFinish).toEqual(['restarting']);
    // 中途斷掉（全面檢查第二組 6）：不送錯誤，畫面寫「沒回答完」
    const tail = events.filter((e) => e.runId === 'r1').slice(-2);
    expect(tail.map((e) => e.type)).toEqual(['state', 'finish']);
    expect(tail.map((e) => e.seq)).toEqual([3, 4]);
    expect(tail[0]).toMatchObject({ state: 'failed' });
    expect(tail[1]).toMatchObject({ reason: 'interrupted' });
    expect(h.status).toBe('restarting');
    await vi.advanceTimersByTimeAsync(300);
    await flush();
    expect(procs).toHaveLength(2);
    expect(h.status).toBe('running');
  });

  it('已經結束的回答不會被重複收尾', async () => {
    const h = make();
    h.start();
    await flush();
    procs[0]!.event({ runId: 'r1', threadId: 't1', seq: 1, type: 'start', provider: 'fake', model: 'm' });
    procs[0]!.event({ runId: 'r1', threadId: 't1', seq: 2, type: 'finish', reason: 'complete' });
    procs[0]!.crash();
    expect(events.filter((e) => e.runId === 'r1')).toHaveLength(2);
  });

  it('心跳連續 3 次沒回應：判定卡住，強制結束並重啟', async () => {
    const h = make();
    h.start();
    await flush();
    procs[0]!.answerPing = false;
    await vi.advanceTimersByTimeAsync(10_000); // 送出沒回的心跳
    await vi.advanceTimersByTimeAsync(30_000); // 連續 3 次沒回
    await flush();
    expect(procs[0]!.alive).toBe(false);
    await vi.advanceTimersByTimeAsync(300);
    await flush();
    expect(procs).toHaveLength(2);
    expect(h.status).toBe('running');
  });

  it('1 分鐘內當掉 3 次：停止自動重啟，顯示無法啟動；手動重新啟動後恢復', async () => {
    const h = make();
    h.start();
    await flush();
    for (let i = 0; i < 3; i++) {
      now += 5_000;
      procs.at(-1)!.crash();
      await vi.advanceTimersByTimeAsync(300);
      await flush();
    }
    expect(h.status).toBe('failed');
    expect(procs).toHaveLength(3);
    await expect(h.request('chat.send', { text: 'x' })).rejects.toMatchObject({ code: 'agentUnavailable' });
    h.restart();
    await flush();
    expect(procs).toHaveLength(4);
    expect(h.status).toBe('running');
  });

  it('隔超過 1 分鐘的當掉不算在一起', async () => {
    const h = make();
    h.start();
    await flush();
    for (let i = 0; i < 4; i++) {
      now += 40_000;
      procs.at(-1)!.crash();
      await vi.advanceTimersByTimeAsync(300);
      await flush();
    }
    expect(h.status).toBe('running');
  });

  it('Agent 發來的請求不在白名單：一律拒絕', async () => {
    const h = make();
    h.start();
    await flush();
    procs[0]!.emit('message', { kind: 'req', id: 99, fn: 'fs.deleteEverything' });
    const r = procs[0]!.sent.at(-1);
    expect(r).toMatchObject({ kind: 'res', id: 99, ok: false, error: { code: 'notAllowed' } });
  });

  it('Agent 的請求被 Main 擋下來（使用者看得懂的原因）：錯誤碼是 rejected、帶原因；其他的錯是 failed', async () => {
    let err: Error = new UserError('這個時間已經過了');
    const h = new AgentHost({
      fork: () => {
        const p = new FakeProc();
        procs.push(p);
        return p;
      },
      log,
      now: () => now,
      onAgentRequest: () => Promise.reject(err),
    });
    h.start();
    await flush();
    procs[0]!.emit('message', { kind: 'req', id: -1, fn: 'tasks.save' });
    await flush();
    expect(procs[0]!.sent.at(-1)).toMatchObject({
      kind: 'res',
      id: -1,
      ok: false,
      error: { code: 'rejected', message: '這個時間已經過了' },
    });
    err = new Error('boom');
    procs[0]!.emit('message', { kind: 'req', id: -2, fn: 'tasks.save' });
    await flush();
    expect(procs[0]!.sent.at(-1)).toMatchObject({ kind: 'res', id: -2, ok: false, error: { code: 'failed' } });
  });

  it('App 結束時停止 Agent，不會重啟', async () => {
    const h = make();
    h.start();
    await flush();
    h.stop();
    await flush();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(procs).toHaveLength(1);
  });
});
