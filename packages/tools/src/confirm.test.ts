// 工具執行中問使用者（askUser，09 §21）：Mastra 原生的 suspend / resumeData，Mastra 的 ctx 用假的
import { describe, expect, it } from 'vitest';
import { UserError } from '@projecta/shared';
import { askUser, asReply, parkedCard, saidYes, saveFromCard, type CardRequest } from './confirm.js';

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
  reason: 'HR 需要重新登入',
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

  it('回覆只給同一種卡：接回的是登入的卡，伺服器接著要你填資料 → 再跳一張', async () => {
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

  it('工具執行中的卡：只有允許才做；拒絕、等的時候按停止、一律允許（這幾種卡沒有）都不做', () => {
    expect(saidYes({ decision: 'allow' })).toBe(true);
    for (const decision of ['deny', 'stopped', 'allowAlways'] as const) expect(saidYes({ decision })).toBe(false);
  });

  it('可以改內容的卡存不了：Main 擋下來的帶著原因再跳一次（回 null）；其他的錯照樣丟出來；存好了回結果', async () => {
    const req = card({ toolName: 'createTask', level: 'danger', reason: '建立任務「週報」', args: { name: '改過的' } });
    const { ctx, suspended } = ctxOf({ decision: 'allow' }, req);
    expect(await saveFromCard(ctx, req, async () => 'id-1')).toEqual({ value: 'id-1' });
    expect(suspended).toEqual([]);
    expect(await saveFromCard(ctx, req, () => Promise.reject(new UserError('這個時間已經過了')))).toBeNull();
    expect(suspended).toEqual([{ ...req, problem: '這個時間已經過了' }]);
    await expect(saveFromCard(ctx, req, () => Promise.reject(new Error('沒有回應')))).rejects.toThrow('沒有回應');
    expect(suspended).toHaveLength(1);
  });
});
