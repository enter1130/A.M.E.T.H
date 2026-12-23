// 從對話存成 Skill 的工具（09 §17 步驟 6、§21）：Mastra 的 ctx（暫停、接回）和 Main 用假的
import { describe, expect, it } from 'vitest';
import type { Reply } from './confirm.js';
import { createSkillTools, skillToolAsk } from './skills.js';

type AnyTool = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
const draft = { name: '報價單計算', description: '要算報價單時使用', instructions: '1. 加總\n2. 加 5% 稅' };

/** reply：接回時使用者的回覆；null＝第一次執行（卡片跳出來，這次回答暫停） */
const run = async (reply: Reply | null, input: object = draft) => {
  const asked: { toolName: string; level: string; reason: string; args: unknown }[] = [];
  const saved: unknown[] = [];
  const t = createSkillTools({
    request: async (_fn, a) => {
      saved.push(a);
      return 'skill-1';
    },
  });
  const r = await (t.skill_create as unknown as AnyTool).execute(input, {
    agent: {
      toolCallId: 'c1',
      ...(reply ? { resumeData: reply, suspendPayload: { level: 'danger' } } : {}),
      suspend: async (p: (typeof asked)[number]) => void asked.push(p),
    },
  });
  return { r: r as Record<string, unknown> | string | undefined, asked, saved };
};

describe('skill_create', () => {
  it('每次都問（可以改內容的卡），卡片帶著草稿；卡片跳出來時這次回答暫停，還沒存', async () => {
    const { r, asked, saved } = await run(null);
    expect(asked).toEqual([
      { toolName: 'skill_create', level: 'danger', reason: '新增 Skill「報價單計算」', args: draft },
    ]);
    expect(r).toBeUndefined();
    expect(saved).toEqual([]);
  });

  it('按了儲存：用卡片上改好的內容經 Main 存（09 §21 決定 ③），回報實際存的名稱', async () => {
    const edited = { ...draft, name: '報價單（改過）' };
    const { r, saved } = await run({ decision: 'allow', content: edited });
    expect(saved).toEqual([{ draft: edited }]);
    expect((r as { ok: string }).ok).toContain('報價單（改過）');
    // 沒有改內容：存原本的草稿
    expect((await run({ decision: 'allow' })).saved).toEqual([{ draft }]);
  });

  it('助理填了要用的 MCP 工具：確認卡拿得到（預先勾伺服器），存的草稿不含（技術驗證 58）', async () => {
    const withTools = { ...draft, mcpTools: ['currency_conversion_convert_currency'] };
    expect((await run(null, withTools)).asked.map((a) => a.args)).toEqual([withTools]);
    const { r, saved } = await run({ decision: 'allow' }, withTools);
    expect(saved).toEqual([{ draft }]);
    expect((r as { ok: string }).ok).toBe('已存成 Skill「報價單計算」（skill-1），在這個對話的個人檔案啟用了');
  });

  it('按取消：回報沒有存（一般的結果，不是失敗）', async () => {
    const { r, saved } = await run({ decision: 'deny' });
    // 取消：比照建立任務（技術驗證 77）
    expect(r).toBe(
      '使用者在確認卡上按了取消，Skill 沒有存。照實跟使用者說沒有存；使用者沒有再要求就不要再呼叫 skill_create。',
    );
    expect(saved).toEqual([]);
  });

  it('存不了：丟錯（原因交給模型）', async () => {
    const t = createSkillTools({
      request: async () => {
        throw new Error('名稱已經有了');
      },
    });
    const ctx = { agent: { resumeData: { decision: 'allow' }, suspendPayload: { level: 'danger' } } };
    await expect((t.skill_create as unknown as AnyTool).execute(draft, ctx)).rejects.toThrow('名稱已經有了');
  });
});

/** 對話中修改、刪除（UI-42）：Main 用假的，有一個 Skill、一個任務指定它 */
const OLD = {
  id: 'skill-1',
  name: '會議紀錄整理',
  description: '整理會議時使用',
  instructions: '1. 出席者\n2. 決議',
  references: [{ file: '範本.md', text: '範本' }],
  importedFrom: 'meeting',
  usage: '任務「週會」指定了它，重複的會暫停，要改成別的 Skill 才能再執行。',
};
const fakeMain = () => {
  const calls: [string, Record<string, unknown>][] = [];
  const request = async (fn: string, a: Record<string, unknown>) => {
    calls.push([fn, a]);
    if (fn === 'skills.get') return a.id === OLD.id ? OLD : null;
    if (fn === 'skills.list')
      return [
        { id: OLD.id, name: OLD.name, description: OLD.description, instructions: OLD.instructions, enabled: true },
      ];
    return 'skill-1';
  };
  return { calls, tools: createSkillTools({ request }), request };
};
const exec = (t: unknown, input: object, reply: Reply | null, asked: unknown[] = []) =>
  (t as AnyTool).execute(input, {
    agent: {
      toolCallId: 'c1',
      ...(reply ? { resumeData: reply, suspendPayload: { level: 'danger' } } : {}),
      suspend: async (p: unknown) => void asked.push(p),
    },
  }) as Promise<Record<string, unknown> | string | undefined>;

describe('skill_list、skill_update、skill_delete（UI-42）', () => {
  it('查看：Main 的清單（有中文名稱）', async () => {
    const m = fakeMain();
    expect(await exec(m.tools.skill_list, {}, null)).toEqual({
      skills: [
        {
          id: 'skill-1',
          name: '會議紀錄整理',
          description: OLD.description,
          instructions: OLD.instructions,
          enabled: true,
        },
      ],
    });
  });

  it('修改：卡片帶入原本的加上助理改的、原本的內容和 ID；按了照卡片存，參考檔和匯入來源照原本的', async () => {
    const m = fakeMain();
    const asked: { args: Record<string, unknown>; reason: string }[] = [];
    await exec(m.tools.skill_update, { id: 'skill-1', instructions: '1. 出席者\n2. 決議\n3. 下次開會' }, null, asked);
    expect(asked[0]).toMatchObject({
      reason: '修改 Skill「會議紀錄整理」',
      args: {
        id: 'skill-1',
        name: '會議紀錄整理',
        instructions: '1. 出席者\n2. 決議\n3. 下次開會',
        before: { instructions: '1. 出席者\n2. 決議' },
      },
    });
    const form = {
      name: '會議紀錄',
      description: '整理會議時使用',
      instructions: '1. 出席者\n2. 決議\n3. 下次開會',
      mcp: [],
    };
    const r = await exec(
      m.tools.skill_update,
      { id: 'skill-1', instructions: form.instructions },
      { decision: 'allow', content: form },
    );
    expect(m.calls.at(-1)).toEqual([
      'skills.save',
      {
        id: 'skill-1',
        draft: { ...form, references: OLD.references, importedFrom: 'meeting' },
      },
    ]);
    // 使用者在卡上改了名稱：告訴助理照存好的說（全面檢查第二組 10）
    expect((r as { ok: string }).ok).toContain('使用者在確認卡上改過：名稱「會議紀錄整理」→「會議紀錄」');
  });

  it('修改、刪除找不到：丟錯，叫助理用 skill_list 查；按取消回報沒有修改', async () => {
    const m = fakeMain();
    await expect(exec(m.tools.skill_update, { id: 'skill-x' }, null)).rejects.toThrow('skill_list');
    await expect(exec(m.tools.skill_delete, { id: 'skill-x' }, null)).rejects.toThrow('skill_list');
    expect(await exec(m.tools.skill_update, { id: 'skill-1' }, { decision: 'deny' })).toContain('沒有修改');
  });

  it('刪除：執行前問（危險，標題寫名稱、下面寫指定它的任務）；刪了經 Main，結果帶名稱', async () => {
    const m = fakeMain();
    const ask = skillToolAsk(m.request);
    expect(await ask('skill_delete', { id: 'skill-1' })).toEqual({
      level: 'danger',
      reason: '刪除 Skill「會議紀錄整理」',
      warn: '刪除每次都會問，不能一律允許。',
      note: OLD.usage,
    });
    expect(await ask('skill_delete', { id: 'skill-x' })).toBeUndefined();
    expect(await ask('skill_update', { id: 'skill-1' })).toBeUndefined();
    const r = await exec(m.tools.skill_delete, { id: 'skill-1' }, null);
    expect(m.calls.at(-1)).toEqual(['skills.remove', { id: 'skill-1' }]);
    expect(r).toMatchObject({ name: '會議紀錄整理' });
  });
});
