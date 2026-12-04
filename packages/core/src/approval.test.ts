// 執行前的確認（09 §21）：要不要問、一律允許、預先允許；要問就暫停（Mastra suspend），接回時回使用者的回覆
import { describe, expect, it } from 'vitest';
import type { ConfirmRequest } from '@projecta/tools';
import { asReply, Confirmations } from './approval.js';

/** 假的 Mastra 工具 ctx：記下暫停的內容；resumeData 是接回時的回覆 */
const ctxOf = (resumeData?: unknown) => {
  const suspended: unknown[] = [];
  return {
    ctx: { agent: { toolCallId: 'c1', resumeData, suspend: async (p: unknown) => void suspended.push(p) } },
    suspended,
  };
};
const req = (over: Partial<ConfirmRequest> = {}): ConfirmRequest => ({
  toolName: 'moveFiles',
  args: { n: 1 },
  level: 'confirm',
  reason: '搬移',
  ...over,
});

describe('要不要問', () => {
  it('安全等級：不問，直接允許', async () => {
    const { ctx, suspended } = ctxOf();
    expect(await new Confirmations().for('t')(ctx, req({ level: 'safe' }))).toEqual({ decision: 'allow' });
    expect(suspended).toEqual([]);
  });

  it('要問：暫停（存下確認卡要的內容），回 null', async () => {
    const { ctx, suspended } = ctxOf();
    expect(await new Confirmations().for('t')(ctx, req())).toBeNull();
    expect(suspended).toEqual([{ toolName: 'moveFiles', args: { n: 1 }, level: 'confirm', reason: '搬移' }]);
  });

  it('接回：回使用者的回覆（含改好的內容），不再暫停', async () => {
    const { ctx, suspended } = ctxOf({ decision: 'allow', content: { name: '改過' } });
    expect(await new Confirmations().for('t')(ctx, req())).toEqual({ decision: 'allow', content: { name: '改過' } });
    expect(suspended).toEqual([]);
  });

  it('接回的資料不是我們的格式：不算回覆，照樣暫停', async () => {
    expect(asReply({ approved: true })).toBeNull();
    const { ctx, suspended } = ctxOf({ approved: true });
    expect(await new Confirmations().for('t')(ctx, req())).toBeNull();
    expect(suspended).toHaveLength(1);
  });
});

describe('一律允許', () => {
  it('需確認等級按「一律允許」：這個對話之後不問，別的對話照問；刪除對話就忘掉', async () => {
    const c = new Confirmations();
    expect(await c.for('t')(ctxOf({ decision: 'allowAlways' }).ctx, req())).toEqual({ decision: 'allowAlways' });
    expect(await c.for('t')(ctxOf().ctx, req())).toEqual({ decision: 'allow' });
    expect(await c.for('other')(ctxOf().ctx, req())).toBeNull();
    c.forgetThread('t');
    expect(await c.for('t')(ctxOf().ctx, req())).toBeNull();
  });

  it('危險等級不接受「一律允許」：當成只允許這一次，下次照問；「使用者已回覆」送實際的決定（允許）', async () => {
    const c = new Confirmations();
    const danger = req({ toolName: 'deleteFiles', level: 'danger' });
    const out: unknown[] = [];
    expect(await c.for('t', [], (b) => out.push(b))(ctxOf({ decision: 'allowAlways' }).ctx, danger)).toEqual({
      decision: 'allow',
    });
    expect(out).toEqual([
      { type: 'userResponded', toolCallId: 'c1', kind: 'approval', decision: 'allow' },
      { type: 'state', state: 'usingTool' },
    ]);
    expect(await c.for('t')(ctxOf().ctx, danger)).toBeNull();
  });

  it('接回時按的是停止：不送「使用者已回覆」（04 §7）；拒絕只送「使用者已回覆」', async () => {
    const out: unknown[] = [];
    const c = new Confirmations();
    await c.for('t', [], (b) => out.push(b))(ctxOf({ decision: 'stopped' }).ctx, req());
    expect(out).toEqual([]);
    await c.for('t', [], (b) => out.push(b))(ctxOf({ decision: 'deny' }).ctx, req());
    expect(out).toEqual([{ type: 'userResponded', toolCallId: 'c1', kind: 'approval', decision: 'deny' }]);
  });
});

describe('預先允許（任務執行，09 §19 決定 ③）', () => {
  it('需確認等級、在預先允許裡：不問，直接允許', async () => {
    expect(await new Confirmations().for('t', ['moveFiles'])(ctxOf().ctx, req())).toEqual({ decision: 'allow' });
  });

  it('不在預先允許裡：照樣暫停等回覆', async () => {
    expect(await new Confirmations().for('t', ['mastra_workspace_write_file'])(ctxOf().ctx, req())).toBeNull();
  });

  it('危險等級（例如刪除）：就算在預先允許裡也要問', async () => {
    const danger = req({ toolName: 'deleteFiles', level: 'danger' });
    expect(await new Confirmations().for('t', ['deleteFiles'])(ctxOf().ctx, danger)).toBeNull();
  });
});
