// 回答的時間和結果（2026-12-02）：照事件記；結束時還沒結束的思考算到現在、沒有結果的步驟算被停止；存進資料庫再讀回來接著記
import { describe, expect, it } from 'vitest';
import { RunTiming } from './run-timing.js';

describe('RunTiming', () => {
  it('思考秒數（至少 1 秒）、每一步的秒數和決定、步數上限', () => {
    const t = new RunTiming();
    t.see({ type: 'reasoning', text: '想' }, 1_000);
    t.see({ type: 'reasoning', text: '想' }, 2_000);
    t.see({ type: 'text', text: '好' }, 4_400);
    t.see({ type: 'toolCall', toolCallId: 'a', toolName: 'x', args: {} }, 5_000);
    t.see({ type: 'userResponded', toolCallId: 'a', decision: 'allow' }, 6_000);
    t.see({ type: 'toolResult', toolCallId: 'a', result: { ok: true }, isError: false }, 7_500);
    t.see({ type: 'toolCall', toolCallId: 'b', toolName: 'x', args: {} }, 8_000);
    t.see({ type: 'toolResult', toolCallId: 'b', result: { stopped: true }, isError: false }, 8_200);
    t.see({ type: 'toolCall', toolCallId: 'c', toolName: 'x', args: {} }, 9_000);
    expect(t.result('stepLimit', 10_000)).toEqual({
      thinkSec: 3,
      reason: 'stepLimit',
      steps: { a: { sec: 2.5, decided: 'allow' }, b: { sec: 0.2, stopped: true }, c: { stopped: true } },
    });
  });

  it('思考到最後都沒有文字：算到結束；很短的也顯示 1 秒；沒有步驟時不帶 steps', () => {
    const t = new RunTiming();
    t.see({ type: 'reasoning', text: '想' }, 1_000);
    expect(t.result(undefined, 1_200)).toEqual({ thinkSec: 1 });
    // 被模型切掉的回答也記原因（重開 App 後還看得到）
    expect(t.result('length', 1_200)).toEqual({ thinkSec: 1, reason: 'length' });
  });

  it('存進資料庫（JSON）再讀回來接著記；接回時再送一次同一個工具呼叫，開始時間不變', () => {
    const a = new RunTiming();
    a.see({ type: 'toolCall', toolCallId: 'a', toolName: 'x', args: {} }, 1_000);
    const b = new RunTiming(JSON.parse(JSON.stringify(a.state)));
    b.see({ type: 'toolCall', toolCallId: 'a', toolName: 'x', args: {} }, 50_000);
    b.see({ type: 'userResponded', toolCallId: 'a', decision: 'deny' }, 60_000);
    b.see({ type: 'toolResult', toolCallId: 'a', result: { error: '使用者拒絕' }, isError: false }, 61_000);
    expect(b.result(undefined, 62_000)).toEqual({ steps: { a: { sec: 60, decided: 'deny' } } });
    // 讀回來的是複本：原本那份不受影響
    expect(a.state.steps.a!.to).toBeUndefined();
  });

  it('整理之前的對話：多次整理加起來；失敗的不算；很短也顯示 1 秒', () => {
    const t = new RunTiming();
    t.see({ type: 'organize', phase: 'start' }, 1_000);
    t.see({ type: 'organize', phase: 'end' }, 3_000);
    t.see({ type: 'organize', phase: 'start' }, 4_000);
    t.see({ type: 'organize', phase: 'failed' }, 9_000);
    t.see({ type: 'organize', phase: 'start' }, 10_000);
    t.see({ type: 'organize', phase: 'end' }, 11_500);
    expect(t.result(undefined, 12_000)).toEqual({ organizeSec: 4 });
    const u = new RunTiming();
    u.see({ type: 'organize', phase: 'start' }, 1_000);
    u.see({ type: 'organize', phase: 'end' }, 1_000);
    expect(u.result(undefined, 2_000)).toEqual({ organizeSec: 1 });
  });
});
