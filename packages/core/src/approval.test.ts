// 執行前的確認：任務執行的預先允許（09 §19 決定 ③）
import { describe, expect, it } from 'vitest';
import type { ChatEventBody } from '@projecta/shared';
import { ApprovalGate, type AskArgs } from './approval.js';

const ask = (over: Partial<AskArgs>) => {
  const out: ChatEventBody[] = [];
  const gate = new ApprovalGate();
  const p = gate.ask({
    threadId: 't',
    toolCallId: 'c1',
    toolName: 'moveFiles',
    args: {},
    level: 'confirm',
    reason: '搬移',
    signal: new AbortController().signal,
    out: (b) => out.push(b),
    ...over,
  });
  return { gate, p, out };
};

describe('預先允許（任務執行）', () => {
  it('需確認等級、在預先允許裡：不問，直接允許', async () => {
    const { p, out } = ask({ allow: ['moveFiles'] });
    expect(await p).toBe('allow');
    expect(out).toEqual([]);
  });

  it('不在預先允許裡：照樣跳確認卡等回覆', async () => {
    const { gate, p, out } = ask({ allow: ['writeTextFile'] });
    expect(out.map((b) => b.type)).toEqual(['state', 'approvalRequired']);
    gate.respond('c1', 'deny');
    expect(await p).toBe('deny');
  });

  it('危險等級（例如刪除）：就算在預先允許裡也要問', () => {
    const { out } = ask({ toolName: 'deleteFiles', level: 'danger', allow: ['deleteFiles'] });
    expect(out.map((b) => b.type)).toEqual(['state', 'approvalRequired']);
  });
});
