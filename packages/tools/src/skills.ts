// 對話中的 Skill（09 §17 步驟 6、07 §5.9、10 §8、UI-26、UI-42）：跟任務一樣能新增、查看、修改、刪除，經 Main 存（跟設定頁同一份）
// 新增、修改：助理整理草稿 → 可以改的卡「新增 Skill」「修改 Skill」→ 按「新增」「儲存」後工具拿到改好的內容，經 Main 存
//   （skills.save；新增的在這次回答的個人檔案啟用，09 §21 決定 ③）。每次都問（危險等級：沒有「一律允許」，09 §17 決定 ①）
// 查看：Mastra 的 Skill 清單只有內部名稱，使用者講中文名稱時先查這裡（技術驗證 108：沒有這個 3 次有 1 次找不到）
// 刪除：執行前確認（危險等級，跟刪除任務一樣），確認卡寫名稱和指定它的任務
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { goneText, skillDraftChanges, type SkillBrief, type SkillDetail, type SkillDraft } from '@projecta/shared';
import { askUser, DELETE_WARN, saidYes, saveFromCard, type CardRequest, type Describe } from './confirm.js';

interface SkillToolEnv {
  /** 向 Main 發請求；Agent 附上個人檔案 */
  request(
    fn: 'skills.save' | 'skills.list' | 'skills.get' | 'skills.remove',
    args: Record<string, unknown>,
  ): Promise<unknown>;
}

/** Main 的 skills.get：完整內容，加上刪除確認卡要的「任務「X」指定了它…」 */
type SkillEntry = SkillDetail & { usage: string };

const NOT_FOUND = `${goneText('Skill')}；可以用 skill_list 查`;

async function skillOf(request: SkillToolEnv['request'], id: unknown): Promise<SkillEntry | null> {
  const s = await request('skills.get', { id });
  return s && typeof s === 'object' ? (s as SkillEntry) : null;
}

/**
 * 執行前要問的（07 §3.2）：刪除是危險等級，確認卡的標題寫名稱、下面一行寫指定它的任務（UI-42）。
 * 查不了照樣問，只是標題沒有名稱；沒有這一筆就不問（工具自己回「找不到」，不會刪任何東西）
 */
export function skillToolAsk(request: SkillToolEnv['request']): Describe {
  return async (toolName, args) => {
    if (toolName !== 'skill_delete') return undefined;
    const input = (args ?? {}) as { id?: unknown };
    let s: SkillEntry | null;
    try {
      s = await skillOf(request, input.id);
    } catch {
      return { level: 'danger', reason: '刪除 Skill', warn: DELETE_WARN };
    }
    if (!s) return undefined;
    return {
      level: 'danger',
      reason: `刪除 Skill「${s.name}」`,
      warn: DELETE_WARN,
      ...(s.usage ? { note: s.usage } : {}),
    };
  };
}

/** 「新增 Skill」卡按取消時回給模型的話：比照建立任務（技術驗證 77） */
const SKILL_CANCELLED =
  '使用者在確認卡上按了取消，Skill 沒有存。照實跟使用者說沒有存；使用者沒有再要求就不要再呼叫 skill_create。';
/** 「修改 Skill」卡按取消 */
const SKILL_UPDATE_CANCELLED =
  '使用者在確認卡上按了取消，沒有修改。照實跟使用者說沒有修改；使用者沒有再要求就不要再呼叫 skill_update。';

/** 存好後的說明：使用者在卡上改過的話，寫出改了哪些、照存好的說（跟任務同一個做法，技術驗證 96） */
function changedNote(filled: Parameters<typeof skillDraftChanges>[0], saved: Parameters<typeof skillDraftChanges>[1]) {
  const changes = skillDraftChanges(filled, saved);
  return changes.length
    ? `使用者在確認卡上改過：${changes.join('；')}。跟使用者說的時候照存好的這份說，不要照你原本填的。`
    : '';
}

const FIELDS = {
  name: z.string().describe('中文名稱'),
  description: z.string().describe('什麼時候用'),
  instructions: z.string().describe('做法（Markdown，一步一步）'),
};

/*
 * 回給模型的結果（Mastra 原生的 outputSchema，跟任務的工具同一個做法：做完時照這個檢查，模型看不到這裡）。
 * 卡片跳出來、回答暫停時回的是空的，Mastra 不檢查（suspend）
 */
const SkillBriefOut = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string(),
  instructions: z.string(),
  enabled: z.boolean(),
}) satisfies z.ZodType<SkillBrief>;
/** 新增、修改、刪除做好了：一句說明，加上名稱 */
const SkillDoneOut = z.object({ ok: z.string(), name: z.string() });

export function createSkillTools(env: SkillToolEnv) {
  const call = env.request;
  return {
    skill_list: createTool({
      id: 'skill_list',
      description: '查看使用者的 Skill（內部名稱、中文名稱、什麼時候用、做法、在目前的個人檔案有沒有啟用）。',
      inputSchema: z.object({}),
      outputSchema: z.object({ skills: z.array(SkillBriefOut) }),
      execute: () => call('skills.list', {}).then((r) => ({ skills: r as SkillBrief[] })),
    }),
    skill_create: createTool({
      id: 'skill_create',
      // 決定 ④：一句話；「什麼時候用」只寫時機（寫了做法，之後助理會不啟用，2026-12-01）
      description:
        '使用者要求把對話中的做法存成 Skill 時使用；「什麼時候用」只寫時機，步驟寫在做法。App 會跳出確認卡讓使用者修改和儲存，你直接呼叫即可。',
      inputSchema: z.object({
        ...FIELDS,
        // 確認卡用工具名稱的前綴預先勾「需要的 MCP 伺服器」（跟這段對話用過的合在一起；技術驗證 58：gemma 15/15 對）
        mcpTools: z.array(z.string()).optional().describe('做法要用到的 MCP 工具（照你看到的工具名稱）；不用就不填'),
      }),
      outputSchema: z.union([SkillDoneOut, z.literal(SKILL_CANCELLED)]),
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
          call('skills.save', { draft: saved }),
        );
        if (!done) return undefined;
        const id = done.value;
        // 帶上 ID：Mastra 的 Skill 清單只給模型 ID，沒有中文名稱；只看過中文名稱時建立任務會把名稱填進 skill（技術驗證 55、56）
        const ref = typeof id === 'string' && id ? `「${saved.name}」（${id}）` : `「${saved.name}」`;
        const note = changedNote(input, saved);
        return { ok: `已存成 Skill${ref}，在這個對話的個人檔案啟用了${note ? `。${note}` : ''}`, name: saved.name };
      },
    }),
    // 修改（UI-42）：跳跟新增同一張卡，帶入原本的內容加上模型的修改；按「儲存」後經 Main 存（skills.save 帶 ID）
    skill_update: createTool({
      id: 'skill_update',
      description:
        '修改一個 Skill（ID 用 skill_list 查），只填要改的欄位；改做法時填改好後的完整做法。App 會跳出確認卡讓使用者修改和儲存，你直接呼叫即可。',
      inputSchema: z
        .object(FIELDS)
        .partial()
        .extend({ id: z.string().describe('Skill 的內部名稱（例如 skill-7f3a）') }),
      outputSchema: z.union([SkillDoneOut, z.literal(SKILL_UPDATE_CANCELLED)]),
      execute: async ({ id, ...edit }, ctx) => {
        const old = await skillOf(call, id);
        if (!old) throw new Error(NOT_FOUND);
        const patch = Object.fromEntries(Object.entries(edit).filter(([, v]) => v !== undefined));
        const filled = { name: old.name, description: old.description, instructions: old.instructions, ...patch };
        const before = { name: old.name, description: old.description, instructions: old.instructions };
        const card: CardRequest = {
          toolName: 'skill_update',
          args: { ...filled, mcp: old.mcp ?? [], before, id },
          level: 'danger',
          reason: `修改 Skill「${old.name}」`,
        };
        const r = await askUser(ctx, card);
        if (!r) return undefined;
        if (!saidYes(r)) return SKILL_UPDATE_CANCELLED;
        const form: Partial<SkillDraft> = (r.content as Partial<SkillDraft> | undefined) ?? filled;
        // 卡片只改名稱、什麼時候用、做法、需要的 MCP 伺服器；參考檔、匯入來源照原本的
        const saved: SkillDraft = {
          name: String(form.name ?? filled.name),
          description: String(form.description ?? filled.description),
          instructions: String(form.instructions ?? filled.instructions),
          references: old.references,
          ...(form.mcp ? { mcp: form.mcp } : old.mcp ? { mcp: old.mcp } : {}),
          ...(old.importedFrom ? { importedFrom: old.importedFrom } : {}),
        };
        const done = await saveFromCard(ctx, { ...card, args: { ...saved, before, id } }, () =>
          call('skills.save', { draft: saved, id }),
        );
        if (!done) return undefined;
        const note = changedNote({ ...filled, mcp: old.mcp ?? [] }, saved);
        return { ok: `已修改 Skill「${saved.name}」（${id}）${note ? `。${note}` : ''}`, name: saved.name };
      },
    }),
    // 刪除（UI-42）：執行前確認（危險等級）；Main 跟設定頁同一個做法
    skill_delete: createTool({
      id: 'skill_delete',
      description:
        '刪除一個 Skill（ID 用 skill_list 查）。App 會在執行前跳出確認卡讓使用者允許或拒絕，你直接呼叫即可，不要先用文字詢問。',
      inputSchema: z.object({ id: z.string().describe('Skill 的內部名稱（例如 skill-7f3a）') }),
      outputSchema: SkillDoneOut,
      execute: async ({ id }) => {
        const s = await skillOf(call, id);
        if (!s) throw new Error(NOT_FOUND);
        await call('skills.remove', { id });
        return { ok: `已刪除 Skill「${s.name}」${s.usage ? `。${s.usage}` : ''}`, name: s.name };
      },
    }),
  };
}
