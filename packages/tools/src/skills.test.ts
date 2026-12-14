// 從對話存成 Skill 的工具（09 §17 步驟 6、§21）：Mastra 的 ctx（暫停、接回）和 Main 用假的
import { describe, expect, it } from 'vitest';
import type { Reply } from './confirm.js';
import { createSkillTools } from './skills.js';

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
    expect((r as { ok: string }).ok).toBe('已存成 Skill「報價單計算」（skill-1），在目前的個人檔案啟用了');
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
