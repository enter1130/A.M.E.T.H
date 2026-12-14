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
      thinkSecs: [3],
      reason: 'stepLimit',
      steps: { a: { sec: 2.5, decided: 'allow' }, b: { sec: 0.2, stopped: true }, c: { stopped: true } },
    });
  });

  it('思考到最後都沒有文字：算到結束；很短的也顯示 1 秒；沒有步驟時不帶 steps', () => {
    const t = new RunTiming();
    t.see({ type: 'reasoning', text: '想' }, 1_000);
    expect(t.result(undefined, 1_200)).toEqual({ thinkSecs: [1] });
    // 被模型切掉的回答也記原因（重開 App 後還看得到）
    expect(t.result('length', 1_200)).toEqual({ thinkSecs: [1], reason: 'length' });
  });

  it('每段思考分開記（UI-21）：到出現文字、工具呼叫、開始整理為止；整理失敗時前後接成一段', () => {
    const t = new RunTiming();
    t.see({ type: 'reasoning', text: '想' }, 0);
    t.see({ type: 'toolCall', toolCallId: 'a', toolName: 'x', args: {} }, 3_000);
    t.see({ type: 'toolResult', toolCallId: 'a', result: {}, isError: false }, 3_500);
    t.see({ type: 'reasoning', text: '再想' }, 4_000);
    t.see({ type: 'reasoning', text: '還在想' }, 7_000);
    t.see({ type: 'organize', phase: 'start' }, 10_000);
    t.see({ type: 'organize', phase: 'end' }, 12_000);
    t.see({ type: 'reasoning', text: '整理完再想' }, 12_000);
    t.see({ type: 'text', text: '好' }, 14_000);
    t.see({ type: 'reasoning', text: '寫完又想' }, 15_000);
    expect(t.result(undefined, 15_200).thinkSecs).toEqual([3, 6, 2, 1]);
    // 整理失敗：那一行會拿掉，前後的思考算同一段（整理的時間不算）
    const f = new RunTiming();
    f.see({ type: 'reasoning', text: '想' }, 0);
    f.see({ type: 'organize', phase: 'start' }, 2_000);
    f.see({ type: 'organize', phase: 'failed' }, 9_000);
    f.see({ type: 'reasoning', text: '接著想' }, 9_000);
    f.see({ type: 'text', text: '好' }, 12_000);
    expect(f.result(undefined, 12_000).thinkSecs).toEqual([5]);
  });

  it('Mastra 整步拿掉的那一步（只有工作記憶）：那一步開的思考不算，後面的秒數不會往前錯一格', () => {
    const t = new RunTiming();
    t.see({ type: 'reasoning', text: '想' }, 0);
    t.see({ type: 'toolCall', toolCallId: 'm', toolName: 'updateWorkingMemory', args: {} }, 3_000);
    t.dropThinksFrom(0);
    t.see({ type: 'reasoning', text: '想' }, 4_000);
    t.see({ type: 'text', text: '好' }, 9_000);
    expect(t.result(undefined, 10_000).thinkSecs).toEqual([5]);
  });

  it('暫停等確認：還沒想完的那段存起來，接回後接著記', () => {
    const a = new RunTiming();
    a.see({ type: 'reasoning', text: '想' }, 0);
    a.see({ type: 'toolCall', toolCallId: 'a', toolName: 'x', args: {} }, 2_000);
    const b = new RunTiming(JSON.parse(JSON.stringify(a.state)));
    b.see({ type: 'toolResult', toolCallId: 'a', result: {}, isError: false }, 30_000);
    b.see({ type: 'reasoning', text: '再想' }, 31_000);
    b.see({ type: 'text', text: '好' }, 35_000);
    expect(b.result(undefined, 35_000).thinkSecs).toEqual([2, 4]);
    // 讀回來的是複本：原本那份不受影響
    expect(a.state.thinks).toHaveLength(1);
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
});
