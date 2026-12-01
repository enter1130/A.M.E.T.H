// 對話中建立任務（09 §19 步驟 4）：createTask 跳確認卡（危險等級＝每次都問），按「建立」才算；確認用假的
import { describe, expect, it } from 'vitest';
import { draftFromArgs, type CreateTaskArgs } from '@projecta/shared';
import type { GateResult } from './files.js';
import { createTaskTools } from './tasks.js';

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

const run = async (input: CreateTaskArgs, decision: GateResult) => {
  const asked: { level: string; reason: string; args: unknown }[] = [];
  const t = createTaskTools({
    signal: new AbortController().signal,
    ask: async (a) => {
      asked.push({ level: a.level, reason: a.reason, args: a.args });
      return decision;
    },
    request: async () => ({}),
  });
  const r = (await (t.createTask as unknown as AnyTool).execute(input, { agent: { toolCallId: 'c1' } })) as Record<
    string,
    unknown
  >;
  return { r, asked };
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

  it('每次都跳「建立任務」確認卡（危險等級，沒有一律允許），卡片帶著任務的內容；按建立回報已建立，取消回報沒有建立', async () => {
    const a = await run(weekly, 'allow');
    expect(a.asked).toEqual([{ level: 'danger', reason: '建立任務「整理週報」', args: draftFromArgs(weekly) }]);
    expect(a.r.ok).toContain('已建立任務');
    expect((await run(weekly, 'deny')).r.error).toContain('沒有建立任務');
    expect((await run(weekly, 'stopped')).r.error).toBe('使用者已停止');
  });
});
