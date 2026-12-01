// 從對話存成 Skill（09 §17 步驟 6、07 §5.9、10 §8）：助理整理草稿 → 確認卡「新增 Skill」（可以改）→ 按「儲存」才存
// 存是畫面按「儲存」時走設定頁同一條 skills.save（決定 ②），存好才回覆「允許」；這裡只等確認
// 每次都問（危險等級：沒有「一律允許」，決定 ①）
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import type { FileToolEnv } from './files.js';

export interface SkillToolEnv {
  signal: AbortSignal;
  ask: FileToolEnv['ask'];
}

const toolCallIdOf = (ctx: unknown) => String((ctx as { agent?: { toolCallId?: string } })?.agent?.toolCallId ?? '');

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
        const d = await env.ask({
          toolCallId: toolCallIdOf(ctx),
          toolName: 'skill_create',
          args: input,
          level: 'danger',
          reason: `新增 Skill「${input.name}」`,
        });
        if (d === 'stopped') return { error: '使用者已停止' };
        if (d === 'deny') return { error: '使用者取消了，沒有存成 Skill' };
        return { ok: '使用者確認後已存成 Skill（內容可能在確認卡上改過），在目前的個人檔案啟用了' };
      },
    }),
  };
}
