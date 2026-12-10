// 工具執行中問使用者（askUser，09 §21）：Mastra 原生的 suspend / resumeData，Mastra 的 ctx 用假的
import { describe, expect, it } from 'vitest';
import { askUser, asReply, parkedCard, type CardRequest } from './confirm.js';

/** 假的 Mastra 工具 ctx：記下暫停的內容。resumeData＋suspendPayload：接回時 Mastra 給的（使用者的回覆、暫停時存的卡） */
const ctxOf = (resumeData?: unknown, suspendPayload?: unknown) => {
  const suspended: unknown[] = [];
  return {
    ctx: {
      agent: { toolCallId: 'c1', resumeData, suspendPayload, suspend: async (p: unknown) => void suspended.push(p) },
    },
    suspended,
  };
};
const card = (over: Partial<CardRequest> = {}): CardRequest => ({
  toolName: 'skill_create',
  args: { name: '報價單' },
  level: 'danger',
  reason: '新增 Skill「報價單」',
  ...over,
});
const login = card({
  toolName: 'hr_salary',
  level: 'login',
  reason: 'HR 需要重新驗證身分',
  login: { serverId: 'hr', profileId: 'work', server: 'HR' },
});
const question = (message: string) => ({
  server: 'HR',
  message,
  fields: [{ key: 'a', type: 'string' as const, title: '答案', required: true }],
});

describe('askUser', () => {
  it('第一次執行：暫停（存下卡片要的內容），回 null', async () => {
    const { ctx, suspended } = ctxOf();
    expect(await askUser(ctx, card())).toBeNull();
    expect(suspended).toEqual([card()]);
    expect(parkedCard(ctx)).toBeUndefined();
  });

  it('接回：回使用者的回覆（含改好的內容），不再暫停', async () => {
    const { ctx, suspended } = ctxOf({ decision: 'allow', content: { name: '改過' } }, card());
    expect(await askUser(ctx, card())).toEqual({ decision: 'allow', content: { name: '改過' } });
    expect(await askUser(ctxOf({ decision: 'deny' }, card()).ctx, card())).toEqual({ decision: 'deny' });
    expect(suspended).toEqual([]);
    expect(parkedCard(ctx)).toMatchObject({ level: 'danger' });
  });

  it('接回的資料不是我們的格式（例如執行前確認的 approved）：不算回覆，照樣暫停', async () => {
    expect(asReply({ approved: true })).toBeNull();
    const { ctx, suspended } = ctxOf({ approved: true });
    expect(await askUser(ctx, login)).toBeNull();
    expect(suspended).toEqual([login]);
  });

  it('回覆只給同一種卡：接回的是驗證身分的卡，伺服器接著要你填資料 → 再跳一張', async () => {
    const input = question('要請幾天假？');
    const { ctx, suspended } = ctxOf({ decision: 'allow' }, login);
    expect(await askUser(ctx, login)).toEqual({ decision: 'allow' });
    expect(
      await askUser(ctx, card({ toolName: 'hr_salary', level: 'input', reason: 'HR 需要你回答', input })),
    ).toBeNull();
    expect(suspended).toHaveLength(1);
  });

  it('填資料：同一題回使用者填的；接回後問的是別題 → 拒絕，不再跳卡（技術驗證 45 之二）', async () => {
    const first = card({
      toolName: 'hr_leave',
      level: 'input',
      reason: 'HR 需要你回答',
      input: question('要請幾天假？'),
    });
    const second = { ...first, input: question('哪一天開始？') };
    const { ctx, suspended } = ctxOf({ decision: 'allow', content: { a: '3' } }, first);
    expect(await askUser(ctx, first)).toEqual({ decision: 'allow', content: { a: '3' } });
    expect(await askUser(ctx, second)).toEqual({ decision: 'deny' });
    expect(suspended).toEqual([]);
  });
});
