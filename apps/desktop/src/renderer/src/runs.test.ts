// 提問同步到每個視窗（2026-11-30 使用者回報：主視窗送的提問，懸浮球小面板看不到）
import { describe, expect, it } from 'vitest';
import type { LiveRun } from './state';
import { withSent } from './runs';

const sent = { runId: 'r1', threadId: 't1', text: '幫我整理報價單' };
const started: LiveRun = {
  runId: 'r1',
  threadId: 't1',
  userText: '',
  sentAt: 100,
  queued: false,
  started: true,
  answer: '好',
  reasoning: '',
  parts: [],
  toolSteps: 0,
  provider: 'p',
  model: 'm',
};

describe('withSent', () => {
  it('還沒有這次回答：建立一個有提問文字的', () => {
    const rs = withSent([], sent, 200);
    expect(rs).toHaveLength(1);
    expect(rs[0]).toMatchObject({
      runId: 'r1',
      threadId: 't1',
      userText: '幫我整理報價單',
      sentAt: 200,
      started: false,
    });
  });

  it('「開始」事件先到（另一個視窗）：補上提問，回答的內容不動', () => {
    const rs = withSent([started], sent, 300);
    expect(rs).toHaveLength(1);
    expect(rs[0]).toMatchObject({
      userText: '幫我整理報價單',
      sentAt: 300,
      started: true,
      answer: '好',
      provider: 'p',
    });
  });

  it('收到兩次（送出的視窗自己也會收到）：不重複、送出時間不變', () => {
    const once = withSent([], sent, 200);
    const twice = withSent(once, sent, 900);
    expect(twice).toHaveLength(1);
    expect(twice[0]!.sentAt).toBe(200);
  });

  it('附件一起帶過來；別的回答不受影響', () => {
    const other = { ...started, runId: 'r0' };
    const att = [{ name: 'a.pdf', kind: 'pdf' as const, file: 'a.pdf', path: 'C:/x/a.pdf' }];
    const rs = withSent([other], { ...sent, attachments: att }, 200);
    expect(rs).toHaveLength(2);
    expect(rs[0]).toBe(other);
    expect(rs[1]!.attachments).toEqual(att);
  });
});
