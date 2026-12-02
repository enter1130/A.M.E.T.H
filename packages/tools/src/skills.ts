// 從對話存成 Skill（09 §17 步驟 6、07 §5.9、10 §8）：助理整理草稿 → 確認卡「新增 Skill」（可以改）→ 按「儲存」後
// 工具拿到改好的內容，經 Main 存（skills.save，在這次回答的個人檔案啟用；09 §21 決定 ③）
// 每次都問（危險等級：沒有「一律允許」，09 §17 決定 ①）
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import type { SkillDraft } from '@projecta/shared';
import { PAUSED, type Confirm } from './confirm.js';

export interface SkillToolEnv {
  signal: AbortSignal;
  confirm: Confirm;
  /** 向 Main 發請求（skills.save）；Agent 附上個人檔案 */
  request(fn: 'skills.save', args: Record<string, unknown>): Promise<unknown>;
}

export function createSkillTools(env: SkillToolEnv) {
  return {
    skill_create: createTool({
      id: 'skill_create',
      // 決定 ④：一句話；「什麼時候用」只寫時機（寫了做法，之後助理會不啟用，2026-12-01）
      description:
        '使用者要求把對話中的做法存成 Skill 時使用；「什麼時候用」只寫時機，步驟寫在做法。App 會跳出確認卡讓使用者修改和儲存，你直接呼叫即可。',
      inputSchema: z.object({
        name: z.string().describe('中文名稱'),
        description: z.string().describe('什麼時候用'),
        instructions: z.string().describe('做法（Markdown，一步一步）'),
      }),
      execute: async (input, ctx) => {
        if (env.signal.aborted) return { error: '使用者已停止' };
        const r = await env.confirm(ctx, {
          toolName: 'skill_create',
          args: input,
          level: 'danger',
          reason: `新增 Skill「${input.name}」`,
        });
        if (!r) return PAUSED;
        if (r.decision === 'stopped') return { error: '使用者已停止' };
        if (r.decision === 'deny') return { error: '使用者取消了，沒有存成 Skill' };
        const saved = (r.content as SkillDraft | undefined) ?? input;
        try {
          await env.request('skills.save', { draft: saved });
        } catch (e) {
          return { error: String((e as Error)?.message ?? e) };
        }
        return { ok: `已存成 Skill「${saved.name}」，在目前的個人檔案啟用了` };
      },
    }),
  };
}
