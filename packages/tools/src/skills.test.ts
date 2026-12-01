// 從對話存成 Skill 的工具（09 §17 步驟 6）：確認用假的
import { describe, expect, it } from 'vitest';
import type { GateResult } from './files.js';
import { createSkillTools } from './skills.js';

type AnyTool = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
const draft = { name: '報價單計算', description: '要算報價單時使用', instructions: '1. 加總\n2. 加 5% 稅' };

const run = async (decision: GateResult, aborted = false) => {
  const asked: { toolName: string; level: string; reason: string; args: unknown }[] = [];
  const ac = new AbortController();
  if (aborted) ac.abort();
  const t = createSkillTools({
    signal: ac.signal,
    ask: async (a) => {
      asked.push({ toolName: a.toolName, level: a.level, reason: a.reason, args: a.args });
      return decision;
    },
  });
  const r = (await (t.skill_create as unknown as AnyTool).execute(draft, { agent: { toolCallId: 'c1' } })) as Record<
    string,
    unknown
  >;
  return { r, asked };
};

describe('skill_create', () => {
  it('每次都問（危險等級），確認卡帶著草稿；按了儲存回報已存', async () => {
    const { r, asked } = await run('allow');
    expect(asked).toEqual([
      { toolName: 'skill_create', level: 'danger', reason: '新增 Skill「報價單計算」', args: draft },
    ]);
    expect(r.ok).toContain('已存成 Skill');
  });

  it('按取消：回報沒有存', async () => {
    const { r } = await run('deny');
    expect(r.error).toContain('取消');
  });

  it('等確認時按停止、或已經停止：不問、回報已停止', async () => {
    expect((await run('stopped')).r.error).toBe('使用者已停止');
    const { r, asked } = await run('allow', true);
    expect(r.error).toBe('使用者已停止');
    expect(asked).toEqual([]);
  });
});
