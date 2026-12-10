// 對話中建立任務（09 §19 步驟 4、§21）：createTask 跳確認卡（可以改內容，每次都問），按「建立」後用改好的內容經 Main 存；
// 取消提醒：執行前要問（需確認）。Mastra 的 ctx（暫停、接回）和 Main 用假的
import { describe, expect, it } from 'vitest';
import { draftFromArgs, type CreateTaskArgs } from '@projecta/shared';
import type { Reply } from './confirm.js';
import { createTaskTools, taskToolAsk } from './tasks.js';

type AnyTool = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
const weekly: CreateTaskArgs = {
  name: '整理週報',
  schedule: 'weekly',
  time: '16:00',
  weekdays: [5],
  action: 'run',
  text: '幫我整理週報',
  notify: true,
};

/** reply：接回時使用者的回覆；null＝第一次執行（卡片跳出來，這次回答暫停） */
const run = async (input: CreateTaskArgs, reply: Reply | null) => {
  const asked: { level: string; reason: string; args: unknown }[] = [];
  const requests: [string, unknown][] = [];
  const t = createTaskTools({
    request: async (fn, a) => {
      requests.push([fn, a]);
      return 'task-1';
    },
  });
  const r = await (t.createTask as unknown as AnyTool).execute(input, {
    agent: {
      toolCallId: 'c1',
      ...(reply ? { resumeData: reply, suspendPayload: { level: 'danger' } } : {}),
      suspend: async (p: { level: string; reason: string; args: unknown }) =>
        void asked.push({ level: p.level, reason: p.reason, args: p.args }),
    },
  });
  return { r: r as Record<string, unknown> | string | undefined, asked, requests };
};

describe('createTask', () => {
  it('參數轉成任務的內容：每週、單次、工作日的提醒、指定 Skill', () => {
    expect(draftFromArgs(weekly)).toEqual({
      name: '整理週報',
      trigger: { kind: 'weekly', time: '16:00', days: [5] },
      action: { kind: 'run', prompt: '幫我整理週報' },
      notify: true,
    });
    expect(draftFromArgs({ ...weekly, schedule: 'once', time: '2026-12-05T16:00' }).trigger).toEqual({
      kind: 'once',
      at: '2026-12-05T16:00',
    });
    expect(
      draftFromArgs({ name: '打卡', schedule: 'weekdays', time: '09:00', action: 'remind', text: '打卡' }),
    ).toEqual({
      name: '打卡',
      trigger: { kind: 'weekdays', time: '09:00' },
      action: { kind: 'remind', text: '打卡' },
      notify: true,
    });
    expect(draftFromArgs({ ...weekly, skill: 'skill-7f3a' }).action).toEqual({
      kind: 'run',
      prompt: '幫我整理週報',
      skill: { id: 'skill-7f3a' },
    });
  });

  it('每次都跳「建立任務」確認卡（沒有一律允許），卡片帶著任務的內容；按建立回報已建立，取消回報沒有建立', async () => {
    const p = await run(weekly, null);
    expect(p.asked).toEqual([{ level: 'danger', reason: '建立任務「整理週報」', args: draftFromArgs(weekly) }]);
    expect(p.r).toBeUndefined();
    expect(p.requests).toEqual([]);
    const a = await run(weekly, { decision: 'allow' });
    expect((a.r as { ok: string }).ok).toContain('已建立任務');
    expect(a.requests).toEqual([['tasks.save', { draft: draftFromArgs(weekly) }]]);
    const no = await run(weekly, { decision: 'deny' });
    expect(no.r).toBe('使用者取消了，沒有建立任務');
    expect(no.requests).toEqual([]);
  });

  it('按建立：用卡片上改好的內容存（09 §21 決定 ③），回報實際存的名稱', async () => {
    const edited = { ...draftFromArgs(weekly), name: '週報（改過）' };
    const a = await run(weekly, { decision: 'allow', content: edited });
    expect(a.requests).toEqual([['tasks.save', { draft: edited }]]);
    expect((a.r as { ok: string }).ok).toContain('週報（改過）');
  });
});

describe('cancelReminder', () => {
  const pending = [{ id: 'r1', time: '12/11 15:00', text: '開會' }];
  const request =
    (log: string[] = []) =>
    async (fn: string) => {
      log.push(fn);
      return fn === 'tasks.list' ? pending : 'ok';
    };

  it('執行前要問（需確認）：確認卡看得出是哪一筆（內容和時間）；找不到那一筆就不問', async () => {
    const ask = taskToolAsk(request());
    expect(await ask('cancelReminder', { id: 'r1' })).toEqual({
      level: 'confirm',
      reason: '取消提醒「開會」（12/11 15:00）',
      args: { id: 'r1', text: '開會', time: '12/11 15:00' },
    });
    expect(await ask('cancelReminder', { id: '沒有' })).toBeUndefined();
    expect(await ask('createReminder', { at: '2026-12-11T15:00', text: '開會' })).toBeUndefined();
    // 查不了（Main 還沒準備好）：照樣問，只是標題沒有內容
    const broken = taskToolAsk(async () => {
      throw new Error('App 還沒準備好');
    });
    expect(await broken('cancelReminder', { id: 'r1' })).toEqual({ level: 'confirm', reason: '取消提醒' });
  });

  it('取消那一筆；找不到就丟錯', async () => {
    const log: string[] = [];
    const t = createTaskTools({ request: request(log) });
    expect(await (t.cancelReminder as unknown as AnyTool).execute({ id: 'r1' }, {})).toBe('ok');
    expect(log).toEqual(['tasks.list', 'tasks.cancel']);
    await expect((t.cancelReminder as unknown as AnyTool).execute({ id: '沒有' }, {})).rejects.toThrow(
      '找不到這個提醒',
    );
  });
});
