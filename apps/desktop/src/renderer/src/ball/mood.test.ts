// Agent 狀態 → 球的動畫（提案-懸浮球 §4）
import { describe, expect, it } from 'vitest';
import type { ChatEvent } from '@projecta/shared';
import { AgentMood } from './mood';

let seq = 0;
const ev = (runId: string, body: Record<string, unknown>) =>
  ({ runId, threadId: 't', seq: ++seq, ...body }) as unknown as ChatEvent;

describe('球跟著回答的狀態', () => {
  it('思考、工具 → 工作中；等待確認 → 等待確認；完成 → 播一輪完成', () => {
    const m = new AgentMood();
    expect(m.mood).toBe('idle');
    m.onEvent(ev('r1', { type: 'start', provider: 'p', model: 'm' }));
    m.onEvent(ev('r1', { type: 'state', state: 'thinking' }));
    expect(m.mood).toBe('work');
    m.onEvent(ev('r1', { type: 'state', state: 'awaitingApproval' }));
    expect(m.mood).toBe('confirm');
    m.onEvent(ev('r1', { type: 'state', state: 'usingTool' }));
    expect(m.mood).toBe('work');
    expect(m.onEvent(ev('r1', { type: 'finish', reason: 'complete' }))).toBe('done');
    expect(m.mood).toBe('idle');
  });

  it('失敗 → 播一輪失敗；已停止 → 直接待機；步數上限算完成', () => {
    const m = new AgentMood();
    m.onEvent(ev('a', { type: 'start' }));
    expect(m.onEvent(ev('a', { type: 'finish', reason: 'error' }))).toBe('error');
    m.onEvent(ev('b', { type: 'start' }));
    expect(m.onEvent(ev('b', { type: 'finish', reason: 'stopped' }))).toBeNull();
    m.onEvent(ev('c', { type: 'start' }));
    expect(m.onEvent(ev('c', { type: 'finish', reason: 'stepLimit' }))).toBe('done');
    m.onEvent(ev('d', { type: 'start' }));
    expect(m.onEvent(ev('d', { type: 'finish', reason: 'length' }))).toBe('done');
  });

  it('兩個回答：一個還在進行就維持工作中；任何一個等待確認就是等待確認', () => {
    const m = new AgentMood();
    m.onEvent(ev('a', { type: 'start' }));
    m.onEvent(ev('b', { type: 'start' }));
    m.onEvent(ev('b', { type: 'state', state: 'awaitingApproval' }));
    expect(m.mood).toBe('confirm');
    expect(m.onEvent(ev('b', { type: 'finish', reason: 'complete' }))).toBeNull();
    expect(m.mood).toBe('work');
    expect(m.onEvent(ev('a', { type: 'finish', reason: 'complete' }))).toBe('done');
  });

  it('沒看過開頭的回答（球的視窗比較晚開）不影響', () => {
    const m = new AgentMood();
    m.onEvent(ev('x', { type: 'state', state: 'thinking' }));
    expect(m.mood).toBe('idle');
  });

  it('球的視窗重新建立：用 chat.live 補上進行中的回答，等確認的照樣是等待確認；重複、結束後才補到的不算（UI-37 ①）', () => {
    const m = new AgentMood();
    const start = ev('r', { type: 'start' });
    const wait = ev('r', { type: 'state', state: 'awaitingApproval' });
    for (const e of [start, wait]) m.onEvent(e);
    for (const e of [start, wait]) m.onEvent(e);
    expect(m.mood).toBe('confirm');
    m.onEvent(ev('r', { type: 'finish', reason: 'complete' }));
    for (const e of [start, wait]) m.onEvent(e);
    expect(m.mood).toBe('idle');
  });
});
