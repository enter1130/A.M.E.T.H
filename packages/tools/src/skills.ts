// 從對話存成 Skill（09 §17 步驟 6、07 §5.9、10 §8）：助理整理草稿 → 確認卡「新增 Skill」（可以改）→ 按「儲存」後
// 工具拿到改好的內容，經 Main 存（skills.save，在這次回答的個人檔案啟用；09 §21 決定 ③）
// 每次都問（危險等級：沒有「一律允許」，09 §17 決定 ①）
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import type { SkillDraft } from '@projecta/shared';
import { askUser, saidYes, saveFromCard, type CardRequest } from './confirm.js';

interface SkillToolEnv {
  /** 向 Main 發請求（skills.save，回傳存好的 ID）；Agent 附上個人檔案 */
  request(fn: 'skills.save', args: Record<string, unknown>): Promise<unknown>;
}

/** 「新增 Skill」卡按取消時回給模型的話：比照建立任務（技術驗證 77） */
const SKILL_CANCELLED =
  '使用者在確認卡上按了取消，Skill 沒有存。照實跟使用者說沒有存；使用者沒有再要求就不要再呼叫 skill_create。';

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
        // 確認卡用工具名稱的前綴預先勾「需要的 MCP 伺服器」（跟這段對話用過的合在一起；技術驗證 58：gemma 15/15 對）
        mcpTools: z.array(z.string()).optional().describe('做法要用到的 MCP 工具（照你看到的工具名稱）；不用就不填'),
      }),
      execute: async (input, ctx) => {
        const card: CardRequest = {
          toolName: 'skill_create',
          args: input,
          level: 'danger',
          reason: `新增 Skill「${input.name}」`,
        };
        const r = await askUser(ctx, card);
        // 卡片跳了，這次回答暫停
        if (!r) return undefined;
        if (!saidYes(r)) return SKILL_CANCELLED;
        // 沒有卡片改好的內容時存原本的草稿（工具名稱只給卡片用，不存）
        const saved = (r.content as SkillDraft | undefined) ?? {
          name: input.name,
          description: input.description,
          instructions: input.instructions,
        };
        // Main 擋下來（例如名稱重複）：卡片帶著改好的內容再跳一次（做法要用的工具名稱照原本的，卡片預先勾伺服器用）。
        // 其他存不了的丟錯（Mastra 標準：原因交給模型、那一步記成失敗，技術驗證 66）
        const done = await saveFromCard(ctx, { ...card, args: { ...saved, mcpTools: input.mcpTools } }, () =>
          env.request('skills.save', { draft: saved }),
        );
        if (!done) return undefined;
        const id = done.value;
        // 帶上 ID：Mastra 的 Skill 清單只給模型 ID，沒有中文名稱；只看過中文名稱時建立任務會把名稱填進 skill（技術驗證 55、56）
        const ref = typeof id === 'string' && id ? `「${saved.name}」（${id}）` : `「${saved.name}」`;
        return { ok: `已存成 Skill${ref}，在目前的個人檔案啟用了` };
      },
    }),
  };
}
