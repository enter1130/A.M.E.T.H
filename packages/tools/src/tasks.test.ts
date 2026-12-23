// 對話中建立任務（09 §19 步驟 4、§21）：createTask 跳確認卡（可以改內容，每次都問），按「建立」後用改好的內容經 Main 存；
// 修改、刪除（09 §29）：updateTask 跳同一張卡（帶原本的內容），deleteTask 執行前要問（危險等級）。Mastra 的 ctx（暫停、接回）和 Main 用假的
import { describe, expect, it } from 'vitest';
import { draftFromArgs, type CreateTaskArgs, type TaskBrief } from '@projecta/shared';
import { DELETE_WARN, type Reply } from './confirm.js';
import { createTaskTools, mergeTaskEdit, taskToolAsk, TASK_UPDATE_CANCELLED, type TaskEntry } from './tasks.js';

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
    // 沒改：只有存好的名稱和時間
    expect(a.r).toEqual({ ok: '已建立任務「整理週報」：每週五 16:00。', name: '整理週報', time: '每週五 16:00' });
    expect(a.requests).toEqual([['tasks.save', { draft: draftFromArgs(weekly) }]]);
    const no = await run(weekly, { decision: 'deny' });
    // 取消：講清楚是使用者按的、要照實說（技術驗證 77）
    expect(no.r).toBe(
      '使用者在確認卡上按了取消，任務沒有建立。照實跟使用者說沒有建立；使用者沒有再要求就不要再呼叫 createTask。',
    );
    expect(no.requests).toEqual([]);
  });

  it('按建立：用卡片上改好的內容存（09 §21 決定 ③），回報存好的、寫出使用者改了哪些（技術驗證 96）', async () => {
    const edited = {
      ...draftFromArgs(weekly),
      name: '週報（改過）',
      trigger: { kind: 'daily' as const, time: '09:30' },
    };
    const a = await run(weekly, { decision: 'allow', content: edited });
    expect(a.requests).toEqual([['tasks.save', { draft: edited }]]);
    expect((a.r as { ok: string }).ok).toBe(
      '已建立任務「週報（改過）」：每天 09:30。使用者在確認卡上改過：名稱「整理週報」→「週報（改過）」；時間 每週五 16:00 → 每天 09:30。跟使用者說的時候照存好的這張說，不要照你原本填的。',
    );
  });
});

/** Main 的 tasks.get：t1 讓助理做事、r1 單次的提醒，其他找不到 */
const remind = {
  name: '開會',
  trigger: { kind: 'once' as const, at: new Date(2026, 11, 15, 15, 0).toISOString() },
  action: { kind: 'remind' as const, text: '開會' },
};
const infos: Record<string, TaskEntry> = {
  t1: {
    id: 't1',
    name: '整理週報',
    time: '每週五 16:00',
    draft: { ...draftFromArgs(weekly), allow: ['mastra_workspace_write_file'] },
  },
  r1: { id: 'r1', name: '開會', time: '12/15（二）15:00', draft: remind },
};
const fakeMain =
  (log: [string, unknown][] = []) =>
  async (fn: string, a: Record<string, unknown>) => {
    log.push([fn, a]);
    return fn === 'tasks.get' ? (infos[String(a.id)] ?? null) : 'ok';
  };

describe('mergeTaskEdit', () => {
  it('只改填了的欄位，其他照原本；預先允許的操作留著', () => {
    const m = mergeTaskEdit(infos.t1!.draft, { time: '08:30' });
    expect(m).toEqual({ ...infos.t1!.draft, trigger: { kind: 'weekly', time: '08:30', days: [5] } });
  });
  it('暫停、繼續併在修改裡（UI-42，技術驗證 108）：填了就改，沒填照原本的', () => {
    const paused = mergeTaskEdit(infos.t1!.draft, { paused: true });
    expect(paused.paused).toBe(true);
    expect(mergeTaskEdit(paused, { time: '08:30' }).paused).toBe(true);
    expect(mergeTaskEdit(paused, { paused: false }).paused).toBeUndefined();
  });
  it('單次的只改時間（HH:mm）：留原本的日期', () => {
    expect(mergeTaskEdit(remind, { time: '9:00' }).trigger).toEqual({ kind: 'once', at: '2026-12-15T09:00' });
    expect(mergeTaskEdit(remind, { time: '2026-12-16T10:00' }).trigger).toEqual({
      kind: 'once',
      at: '2026-12-16T10:00',
    });
  });
  it('換了頻率：時間格式跟著換（單次改每天只留時間，每週改單次補上下一個到得了的日期）', () => {
    expect(mergeTaskEdit(remind, { schedule: 'daily' }).trigger).toEqual({ kind: 'daily', time: '15:00' });
    const now = new Date('2026-12-20T17:00');
    expect(mergeTaskEdit(infos.t1!.draft, { schedule: 'once' }, now).trigger).toEqual({
      kind: 'once',
      at: '2026-12-21T16:00',
    });
    expect(mergeTaskEdit(infos.t1!.draft, { schedule: 'once', time: '18:00' }, now).trigger).toEqual({
      kind: 'once',
      at: '2026-12-20T18:00',
    });
  });
});

describe('updateTask', () => {
  const edit = async (input: Record<string, unknown>, reply: Reply | null, parkedArgs?: unknown) => {
    const asked: { level: string; reason: string; args: unknown }[] = [];
    const log: [string, unknown][] = [];
    const t = createTaskTools({ request: fakeMain(log) });
    const r = await (t.updateTask as unknown as AnyTool).execute(input, {
      agent: {
        toolCallId: 'c1',
        ...(reply ? { resumeData: reply, suspendPayload: { level: 'danger', args: parkedArgs } } : {}),
        suspend: async (p: { level: string; reason: string; args: unknown }) =>
          void asked.push({ level: p.level, reason: p.reason, args: p.args }),
      },
    });
    return { r: r as Record<string, unknown> | string | undefined, asked, log };
  };

  it('跳「修改任務」卡：帶合起來的內容和原本的內容；還沒存', async () => {
    const p = await edit({ id: 't1', time: '08:30' }, null);
    expect(p.asked).toEqual([
      {
        level: 'danger',
        reason: '修改任務「整理週報」',
        args: { draft: mergeTaskEdit(infos.t1!.draft, { time: '08:30' }), before: infos.t1!.draft },
      },
    ]);
    expect(p.r).toBeUndefined();
    expect(p.log.map(([fn]) => fn)).toEqual(['tasks.get']);
  });

  it('按儲存變更：用卡上改好的內容存（帶 ID），回報名稱和時間；取消：沒有修改', async () => {
    const changed = { ...infos.t1!.draft, trigger: { kind: 'daily' as const, time: '09:00' } };
    const a = await edit({ id: 't1', time: '08:30' }, { decision: 'allow', content: changed });
    expect(a.log.at(-1)).toEqual(['tasks.save', { draft: changed, id: 't1', base: infos.t1!.draft }]);
    expect(a.r).toMatchObject({ name: '整理週報', time: '每天 09:00' });
    // 助理改成 08:30，使用者在卡上又改成每天 09:00：照存好的說
    expect((a.r as { ok: string }).ok).toContain('使用者在確認卡上改過：時間 每週五 08:30 → 每天 09:00。');
    const no = await edit({ id: 't1', time: '08:30' }, { decision: 'deny' });
    expect(no.r).toBe(TASK_UPDATE_CANCELLED);
    expect(no.log.map(([fn]) => fn)).not.toContain('tasks.save');
  });

  it('存的時候帶卡片跳出來時的原本內容（接回時重讀的是現在的，卡片等著時設定頁可能改過，全面檢查 08C-12）', async () => {
    const shown = { ...infos.t1!.draft, name: '卡片跳出來時的名稱' };
    const a = await edit({ id: 't1', time: '08:30' }, { decision: 'allow' }, { before: shown });
    expect(a.log.at(-1)?.[0]).toBe('tasks.save');
    expect((a.log.at(-1)?.[1] as { base: unknown }).base).toEqual(shown);
  });

  it('找不到就丟錯，不跳卡', async () => {
    await expect(edit({ id: '沒有', time: '08:30' }, null)).rejects.toThrow(
      '找不到這個任務，可能已經刪除了；可以用 listTasks 查',
    );
  });
});

describe('deleteTask', () => {
  it('執行前要問（危險等級）：確認卡看得出是哪一筆（名稱和時間）；找不到就不問；查不了照樣問', async () => {
    const ask = taskToolAsk(fakeMain());
    expect(await ask('deleteTask', { id: 't1' })).toEqual({
      level: 'danger',
      reason: '刪除任務「整理週報」· 每週五 16:00',
      warn: DELETE_WARN,
      args: { id: 't1', name: '整理週報', time: '每週五 16:00' },
    });
    expect(await ask('deleteTask', { id: 'r1' })).toMatchObject({ reason: '刪除任務「開會」· 12/15（二）15:00' });
    expect(await ask('deleteTask', { id: '沒有' })).toBeUndefined();
    expect(await ask('updateTask', { id: 't1' })).toBeUndefined();
    const broken = taskToolAsk(async () => {
      throw new Error('App 還沒準備好');
    });
    expect(await broken('deleteTask', { id: 't1' })).toEqual({
      level: 'danger',
      reason: '刪除任務',
      warn: DELETE_WARN,
    });
  });

  it('刪除那一筆（tasks.remove），回報名稱和時間；找不到就丟錯', async () => {
    const log: [string, unknown][] = [];
    const t = createTaskTools({ request: fakeMain(log) });
    expect(await (t.deleteTask as unknown as AnyTool).execute({ id: 'r1' }, {})).toEqual({
      ok: '已刪除任務「開會」（12/15（二）15:00）',
      name: '開會',
      time: '12/15（二）15:00',
    });
    expect(log).toEqual([
      ['tasks.get', { id: 'r1' }],
      ['tasks.remove', { id: 'r1' }],
    ]);
    await expect((t.deleteTask as unknown as AnyTool).execute({ id: '沒有' }, {})).rejects.toThrow('找不到這個任務');
  });
});

describe('listTasks', () => {
  it('工具只有查看、建立、修改、刪除四個；查看回 { tasks }', async () => {
    const row: TaskBrief = {
      id: 't1',
      name: '整理週報',
      time: '每週五 16:00',
      text: '整理',
      what: '讓助理做事',
      status: '等待中',
    };
    const t = createTaskTools({ request: async () => [row] });
    expect(Object.keys(t).sort()).toEqual(['createTask', 'deleteTask', 'listTasks', 'updateTask']);
    expect(await (t.listTasks as unknown as AnyTool).execute({}, {})).toEqual({ tasks: [row] });
  });

  it('查看：Main 回的不是這個樣子時，結果是 Mastra 的檢查錯誤（outputSchema），不會把奇怪的資料交給模型', async () => {
    const t = createTaskTools({ request: async () => [{ id: 't1', name: '整理週報' }] });
    expect(await (t.listTasks as unknown as AnyTool).execute({}, {})).toMatchObject({ error: true });
  });
});
