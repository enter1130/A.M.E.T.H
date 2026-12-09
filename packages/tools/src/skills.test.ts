// 從對話存成 Skill 的工具（09 §17 步驟 6、§21）：確認和 Main 用假的
import { describe, expect, it } from 'vitest';
import { PAUSED, type Reply } from './confirm.js';
import { createSkillTools } from './skills.js';

type AnyTool = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
const draft = { name: '報價單計算', description: '要算報價單時使用', instructions: '1. 加總\n2. 加 5% 稅' };

/** reply：假的使用者回覆；null＝這次回答暫停了（等確認） */
const run = async (reply: Reply | null, aborted = false) => {
  const asked: { toolName: string; level: string; reason: string; args: unknown }[] = [];
  const saved: unknown[] = [];
  const ac = new AbortController();
  if (aborted) ac.abort();
  const t = createSkillTools({
    signal: ac.signal,
    confirm: async (_ctx, a) => {
      asked.push({ toolName: a.toolName, level: a.level, reason: a.reason, args: a.args });
      return reply;
    },
    request: async (_fn, a) => {
      saved.push(a);
      return 'skill-1';
    },
  });
  const r = (await (t.skill_create as unknown as AnyTool).execute(draft, { agent: { toolCallId: 'c1' } })) as Record<
    string,
    unknown
  >;
  return { r, asked, saved };
};

describe('skill_create', () => {
  it('每次都問（危險等級），確認卡帶著草稿；要問時這次回答暫停，還沒存', async () => {
    const { r, asked, saved } = await run(null);
    expect(asked).toEqual([
      { toolName: 'skill_create', level: 'danger', reason: '新增 Skill「報價單計算」', args: draft },
    ]);
    expect(r).toEqual(PAUSED);
    expect(saved).toEqual([]);
  });

  it('按了儲存：用卡片上改好的內容經 Main 存（09 §21 決定 ③），回報實際存的名稱', async () => {
    const edited = { ...draft, name: '報價單（改過）' };
    const { r, saved } = await run({ decision: 'allow', content: edited });
    expect(saved).toEqual([{ draft: edited }]);
    expect(r.ok).toContain('報價單（改過）');
    // 沒有改內容：存原本的草稿
    expect((await run({ decision: 'allow' })).saved).toEqual([{ draft }]);
  });

  it('助理填了要用的 MCP 工具：確認卡拿得到（預先勾伺服器），存的草稿不含（技術驗證 58）', async () => {
    const withTools = { ...draft, mcpTools: ['currency_conversion_convert_currency'] };
    const asked: unknown[] = [];
    const saved: unknown[] = [];
    const t = createSkillTools({
      signal: new AbortController().signal,
      confirm: async (_ctx, a) => {
        asked.push(a.args);
        return { decision: 'allow' };
      },
      request: async (_fn, a) => {
        saved.push(a);
        return 'skill-1';
      },
    });
    const r = (await (t.skill_create as unknown as AnyTool).execute(withTools, {
      agent: { toolCallId: 'c1' },
    })) as Record<string, unknown>;
    expect(asked).toEqual([withTools]);
    expect(saved).toEqual([{ draft }]);
    expect(r.ok).toBe('已存成 Skill「報價單計算」（skill-1），在目前的個人檔案啟用了');
  });

  it('按取消：回報沒有存', async () => {
    const { r, saved } = await run({ decision: 'deny' });
    expect(r.error).toContain('取消');
    expect(saved).toEqual([]);
  });

  it('等確認時按停止、或已經停止：不問、回報已停止', async () => {
    expect((await run({ decision: 'stopped' })).r.error).toBe('使用者已停止');
    const { r, asked } = await run({ decision: 'allow' }, true);
    expect(r.error).toBe('使用者已停止');
    expect(asked).toEqual([]);
  });
});
