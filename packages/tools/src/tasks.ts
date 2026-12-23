// 任務的工具（docs/07 §5.3、§5.4、09 §19、§21、§29）：保存和計時在 Main，工具經 03 §3.7 向 Main 發請求。
// 提醒就是「只提醒」的任務，沒有另外的工具（技術驗證 101）
// 查看是安全；刪除要確認（危險等級，每次都問；Mastra 原生的執行前確認），確認卡顯示名稱和時間；
// 建立、修改每次都跳可以改的卡，使用者按「建立」「儲存變更」後工具拿到改好的內容，經 Main 存（tasks.save）
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import {
  argsFromDraft,
  draftFromArgs,
  fmtTrigger,
  parseTime,
  TASK_NOT_FOUND,
  taskDraftChanges,
  pad2,
  ymd,
  type CreateTaskArgs,
  type TaskBrief,
  type TaskDraft,
} from '@projecta/shared';
import { askUser, DELETE_WARN, parkedCard, saidYes, saveFromCard, type CardRequest, type Describe } from './confirm.js';

interface TaskToolEnv {
  /** 向 Main 發請求；Agent 附上個人檔案和對話 */
  request(
    fn: 'tasks.list' | 'tasks.get' | 'tasks.save' | 'tasks.remove',
    args: Record<string, unknown>,
  ): Promise<unknown>;
}

/** Main 的 tasks.get：這個個人檔案的那一筆（修改、刪除前拿） */
export interface TaskEntry {
  id: string;
  name: string;
  /** 什麼時候（「每天 08:30」「12/15（二）15:00」） */
  time: string;
  draft: TaskDraft;
}

const NOT_FOUND = `${TASK_NOT_FOUND}；可以用 listTasks 查`;

/** 這個個人檔案的那一筆（沒有是 null；查不了就丟錯） */
async function taskOf(request: TaskToolEnv['request'], id: unknown): Promise<TaskEntry | null> {
  const t = await request('tasks.get', { id });
  return t && typeof t === 'object' ? (t as TaskEntry) : null;
}

/**
 * 執行前要問的（07 §3.2）：刪除是危險等級（只有允許、拒絕），確認卡的標題要看得出是哪一筆（先查名稱和時間）。
 * 查不了（Main 還沒準備好）照樣問，只是標題沒有名稱；沒有這一筆就不問（工具自己回「找不到」，不會刪任何東西）
 */
export function taskToolAsk(request: TaskToolEnv['request']): Describe {
  return async (toolName, args) => {
    if (toolName !== 'deleteTask') return undefined;
    const input = (args ?? {}) as { id?: unknown };
    let t: TaskEntry | null;
    try {
      t = await taskOf(request, input.id);
    } catch {
      return { level: 'danger', reason: '刪除任務', warn: DELETE_WARN };
    }
    if (!t) return undefined;
    return {
      level: 'danger',
      reason: `刪除任務「${t.name}」· ${t.time}`,
      warn: DELETE_WARN,
      args: { ...input, name: t.name, time: t.time },
    };
  };
}

/**
 * 修改：模型只填要改的欄位，跟原本的合起來（技術驗證 78）。時間的格式跟著頻率（全面檢查 01-18）：
 * 單次的時間只有 HH:mm 時補日期（原本是單次的留原本的日期，不然是下一個到得了的那天）；重複的只留 HH:mm
 */
export function mergeTaskEdit(old: TaskDraft, edit: Partial<CreateTaskArgs>, now = new Date()): TaskDraft {
  const patch = Object.fromEntries(Object.entries(edit).filter(([, v]) => v !== undefined)) as Partial<CreateTaskArgs>;
  const m: CreateTaskArgs = { ...argsFromDraft(old), ...patch };
  const hm = parseTime(m.time);
  if (m.schedule === 'once' && hm) {
    let d = old.trigger.kind === 'once' ? new Date(old.trigger.at) : new Date(now);
    if (old.trigger.kind !== 'once' && new Date(`${ymd(d)}T${hm}`) <= now) d = new Date(d.getTime() + 86_400_000);
    m.time = `${ymd(d)}T${hm}`;
  } else if (m.schedule !== 'once' && m.schedule !== 'manual' && typeof m.time === 'string' && m.time.includes('T')) {
    // 單次的時間（存的是 ISO，或模型填的 2026-12-05T16:00）→ 那個時刻在這台電腦的 HH:mm
    const d = new Date(m.time);
    if (!Number.isNaN(d.getTime())) m.time = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  return { ...draftFromArgs(m), ...(old.allow ? { allow: old.allow } : {}) };
}

/** 建立、修改任務的欄位（攤平，gemma 比較好填，技術驗證 20） */
const TASK_FIELDS = {
  name: z.string().describe('任務名稱，簡短'),
  schedule: z
    .enum(['once', 'daily', 'weekdays', 'weekly', 'monthly', 'manual'])
    .describe('什麼時候：單次、每天、工作日、每週、每月、手動'),
  time: z.string().optional().describe('時間 HH:mm；單次用 2026-12-05T16:00；手動不用'),
  weekdays: z.array(z.number().int().min(0).max(6)).optional().describe('每週的星期幾，0 是星期日'),
  monthDay: z.number().int().min(1).max(31).optional().describe('每月幾號'),
  action: z.enum(['remind', 'run']).describe('remind：只提醒；run：讓助理做事'),
  text: z.string().describe('提醒時通知上顯示的字，只寫事情本身，例如「開會」；或要助理做的事'),
  skill: z.string().optional().describe('要用的 Skill 的內部名稱（例如 skill-7f3a），沒有就不填'),
  notify: z.boolean().optional().describe('做完要不要通知'),
};

/**
 * 「建立任務」卡按取消時回給模型的話（技術驗證 77：原本只有「使用者取消了，沒有建立任務」，gemma 4/10 用「好像被取消了」帶過、
 * 1/10 叫使用者去按已經取消的卡；講清楚是使用者按的、要照實說後 10/10 都清楚說沒有建立）
 */
export const TASK_CANCELLED =
  '使用者在確認卡上按了取消，任務沒有建立。照實跟使用者說沒有建立；使用者沒有再要求就不要再呼叫 createTask。';
/** 「修改任務」卡按取消時回給模型的話：比照建立（技術驗證 77） */
export const TASK_UPDATE_CANCELLED =
  '使用者在確認卡上按了取消，沒有修改。照實跟使用者說沒有修改；使用者沒有再要求就不要再呼叫 updateTask。';

/**
 * 按「建立」「儲存變更」後回給模型的結果：存好的名稱和時間；使用者在卡片上改過的話，寫出改了哪些、照存好的說
 * （技術驗證 96：只給正確的時間，模型 5/5 還是照自己填的說；寫出「使用者在確認卡上改過…照這張說」後 5/5 說對）
 */
function savedResult(done: string, filled: TaskDraft, saved: TaskDraft) {
  const time = fmtTrigger(saved.trigger);
  const changes = taskDraftChanges(filled, saved);
  const note = changes.length
    ? `使用者在確認卡上改過：${changes.join('；')}。跟使用者說的時候照存好的這張說，不要照你原本填的。`
    : '';
  return { ok: `${done}「${saved.name}」：${time}。${note}`, name: saved.name, time };
}

/*
 * 回給模型的結果（Mastra 原生的 outputSchema：工具做完時照這個檢查，不合就換成錯誤；送給模型的工具定義只有輸入，模型看不到這裡）。
 * 卡片跳出來、回答暫停時回的是空的，Mastra 不檢查（suspend）
 */
const TaskBriefOut = z.object({
  id: z.string(),
  name: z.string(),
  time: z.string(),
  text: z.string(),
  what: z.enum(['只提醒', '讓助理做事']),
  status: z.enum(['等待中', '錯過了', '已結束']),
}) satisfies z.ZodType<TaskBrief>;
/** 建立、修改、刪除做好了：一句說明，加上名稱和時間 */
const TaskDoneOut = z.object({ ok: z.string(), name: z.string(), time: z.string() });

export function createTaskTools(env: TaskToolEnv) {
  // 失敗就丟錯（Mastra 標準：原因交給模型、那一步記成失敗，技術驗證 66）
  const call = env.request;

  return {
    listTasks: createTool({
      id: 'listTasks',
      description:
        '查看使用者的任務，提醒也在這裡（ID、名稱、時間、內容、狀態）。狀態：等待中、錯過了（時間到的時候 App 沒開）、已結束（已經提醒過或做完）。',
      inputSchema: z.object({}),
      outputSchema: z.object({ tasks: z.array(TaskBriefOut) }),
      execute: () => call('tasks.list', {}).then((r) => ({ tasks: r as TaskBrief[] })),
    }),
    // 建立（09 §19、§21 決定 ③）：跳「建立任務」確認卡（可以改），按「建立」後用改好的內容存
    createTask: createTool({
      id: 'createTask',
      description:
        '建立任務：時間到了提醒使用者（remind），或讓助理到時候做一件事（run）；單次、重複都用這個。App 會跳出確認卡讓使用者修改、按「建立」，你直接呼叫即可。',
      inputSchema: z.object(TASK_FIELDS),
      outputSchema: z.union([TaskDoneOut, z.literal(TASK_CANCELLED)]),
      execute: async (input, ctx) => {
        const draft = draftFromArgs(input);
        const card: CardRequest = {
          toolName: 'createTask',
          args: draft,
          level: 'danger',
          reason: `建立任務「${input.name}」`,
        };
        const r = await askUser(ctx, card);
        // 卡片跳了，這次回答暫停
        if (!r) return undefined;
        if (!saidYes(r)) return TASK_CANCELLED;
        const saved = (r.content as TaskDraft | undefined) ?? draft;
        // Main 擋下來（例如時間已經過了）：卡片帶著改好的內容再跳一次
        const done = await saveFromCard(ctx, { ...card, args: saved }, () => call('tasks.save', { draft: saved }));
        return done ? savedResult('已建立任務', draft, saved) : undefined;
      },
    }),
    // 修改（09 §29）：跳出跟建立同一張卡，帶入原本的內容加上模型的修改；按「儲存變更」後經 Main 存（tasks.save 帶 ID）
    updateTask: createTool({
      id: 'updateTask',
      description:
        '修改一個任務（ID 用 listTasks 查），只填要改的欄位；暫停、繼續重複的任務也用這個。App 會跳出確認卡讓使用者修改、按「儲存變更」，你直接呼叫即可。',
      // 暫停、繼續併在這裡，不另外一個工具（技術驗證 108 第二輪：25/25 對）
      inputSchema: z
        .object(TASK_FIELDS)
        .partial()
        .extend({
          id: z.string().describe('任務的 ID'),
          paused: z
            .boolean()
            .optional()
            .describe('重複的任務要暫停填 true（時間到不會執行，任務還在）、要繼續填 false；不改就不填'),
        }),
      outputSchema: z.union([TaskDoneOut, z.literal(TASK_UPDATE_CANCELLED)]),
      execute: async ({ id, ...edit }, ctx) => {
        const t = await taskOf(call, id);
        if (!t) throw new Error(NOT_FOUND);
        const draft = mergeTaskEdit(t.draft, edit);
        const card: CardRequest = {
          toolName: 'updateTask',
          args: { draft, before: t.draft },
          level: 'danger',
          reason: `修改任務「${t.name}」`,
        };
        const r = await askUser(ctx, card);
        // 卡片跳了，這次回答暫停
        if (!r) return undefined;
        if (!saidYes(r)) return TASK_UPDATE_CANCELLED;
        const saved = (r.content as TaskDraft | undefined) ?? draft;
        // 帶卡片跳出來時的內容（接回時工具重新執行，t 是現在的，要用卡片存著的 before）：
        // 卡片等著時設定頁改過就不存，原因寫在卡上（全面檢查 08C-12）
        const base = (parkedCard(ctx)?.args as { before?: TaskDraft } | undefined)?.before ?? t.draft;
        const done = await saveFromCard(ctx, { ...card, args: { draft: saved, before: base } }, () =>
          call('tasks.save', { draft: saved, id, base }),
        );
        return done ? savedResult('已修改任務', draft, saved) : undefined;
      },
    }),
    // 刪除（09 §29）：執行前確認（危險等級）；Main 跟設定頁同一個做法，真的刪掉
    deleteTask: createTool({
      id: 'deleteTask',
      description:
        '刪除一個任務（ID 用 listTasks 查）。App 會在執行前跳出確認卡讓使用者允許或拒絕，你直接呼叫即可，不要先用文字詢問。',
      inputSchema: z.object({ id: z.string().describe('任務的 ID') }),
      outputSchema: TaskDoneOut,
      execute: async ({ id }) => {
        const t = await taskOf(call, id);
        if (!t) throw new Error(NOT_FOUND);
        await call('tasks.remove', { id });
        return { ok: `已刪除任務「${t.name}」（${t.time}）`, name: t.name, time: t.time };
      },
    }),
  };
}
