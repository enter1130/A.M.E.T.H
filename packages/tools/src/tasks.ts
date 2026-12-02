// 提醒和任務的工具（docs/07 §5.3、§5.4、09 §19、§21）：保存和計時在 Main，工具經 03 §3.7 向 Main 發請求
// 建立提醒、查看是安全；取消要確認（避免取消錯的那一筆），確認卡顯示內容和時間；
// 建立任務每次都跳「建立任務」確認卡（可以改），使用者按「建立」後工具拿到改好的內容，經 Main 存（tasks.save）
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { draftFromArgs, type TaskDraft } from '@projecta/shared';
import { PAUSED, type Confirm } from './confirm.js';

export interface TaskToolEnv {
  signal: AbortSignal;
  confirm: Confirm;
  /** 向 Main 發請求；Agent 附上個人檔案和對話 */
  request(
    fn: 'tasks.create' | 'tasks.list' | 'tasks.cancel' | 'tasks.save',
    args: Record<string, unknown>,
  ): Promise<unknown>;
}

export const TASK_TOOL_LEVELS = {
  createReminder: 'safe',
  listReminders: 'safe',
  cancelReminder: 'confirm',
  // 建立任務（09 §19 決定 ①）：每次都跳「建立任務」確認卡，沒有「一律允許」
  createTask: 'danger',
} as const;

type Pending = { id: string; time: string; text: string };
const errText = (e: unknown) => String((e as Error)?.message ?? e);

export function createTaskTools(env: TaskToolEnv) {
  const call = async (fn: Parameters<TaskToolEnv['request']>[0], args: Record<string, unknown>) => {
    if (env.signal.aborted) return { error: '使用者已停止' };
    try {
      return await env.request(fn, args);
    } catch (e) {
      return { error: errText(e) };
    }
  };

  return {
    createReminder: createTool({
      id: 'createReminder',
      description: '建立提醒：時間到了 App 會用系統通知提醒使用者（關掉視窗後也會）。',
      inputSchema: z.object({
        at: z.string().describe('提醒的時間，本地時間，例如 2026-11-28T15:00（可以加時區 +08:00）'),
        text: z.string().describe('提醒的內容，例如「開會」'),
      }),
      execute: (input) => call('tasks.create', { at: input.at, text: input.text }),
    }),
    listReminders: createTool({
      id: 'listReminders',
      description: '查看等待中的提醒和任務（ID、類型、時間、內容）。任務只能請使用者到設定頁「任務」修改或刪除。',
      inputSchema: z.object({}),
      execute: () => call('tasks.list', {}).then((r) => (Array.isArray(r) ? { reminders: r } : r)),
    }),
    // 重複的、或讓助理到時候做事的任務（09 §19 決定 ①）：跳「建立任務」確認卡（可以改），按「建立」後用改好的內容存（09 §21 決定 ③）
    createTask: createTool({
      id: 'createTask',
      description:
        '建立重複的任務，或讓助理到時候做一件事（單次提醒用 createReminder）。App 會跳出確認卡讓使用者修改、按「建立」，你直接呼叫即可。',
      inputSchema: z.object({
        name: z.string().describe('任務名稱，簡短'),
        schedule: z
          .enum(['once', 'daily', 'weekdays', 'weekly', 'monthly', 'manual'])
          .describe('什麼時候：單次、每天、工作日、每週、每月、手動'),
        time: z.string().optional().describe('時間 HH:mm；單次用 2026-12-05T16:00；手動不用'),
        weekdays: z.array(z.number().int().min(0).max(6)).optional().describe('每週的星期幾，0 是星期日'),
        monthDay: z.number().int().min(1).max(31).optional().describe('每月幾號'),
        action: z.enum(['remind', 'run']).describe('remind：只提醒；run：讓助理做事'),
        text: z.string().describe('提醒的內容，或要助理做的事'),
        skill: z.string().optional().describe('要用的 Skill 的內部名稱（例如 skill-7f3a），沒有就不填'),
        notify: z.boolean().optional().describe('做完要不要通知'),
      }),
      execute: async (input, ctx) => {
        if (env.signal.aborted) return { error: '使用者已停止' };
        const draft = draftFromArgs(input);
        const r = await env.confirm(ctx, {
          toolName: 'createTask',
          args: draft,
          level: 'danger',
          reason: `建立任務「${input.name}」`,
        });
        if (!r) return PAUSED;
        if (r.decision === 'stopped') return { error: '使用者已停止' };
        if (r.decision === 'deny') return { error: '使用者取消了，沒有建立任務' };
        const saved = (r.content as TaskDraft | undefined) ?? draft;
        const res = await call('tasks.save', { draft: saved });
        if (res && typeof res === 'object' && 'error' in res) return res;
        return { ok: `已建立任務「${saved.name}」`, ...(saved.name !== draft.name ? { renamedFrom: draft.name } : {}) };
      },
    }),
    cancelReminder: createTool({
      id: 'cancelReminder',
      description:
        '取消一個等待中的提醒（ID 用 listReminders 查）。App 會在執行前跳出確認卡讓使用者允許或拒絕，你直接呼叫即可，不要先用文字詢問。',
      inputSchema: z.object({ id: z.string().describe('提醒的 ID') }),
      execute: async (input, ctx) => {
        if (env.signal.aborted) return { error: '使用者已停止' };
        // 確認卡的標題要看得出是哪一筆：先查內容和時間
        const list = await env.request('tasks.list', {}).catch(() => []);
        const t = (Array.isArray(list) ? (list as Pending[]) : []).find((x) => x.id === input.id);
        if (!t) return { error: '找不到這個提醒，可能已經提醒過或取消了；可以用 listReminders 查' };
        const r = await env.confirm(ctx, {
          toolName: 'cancelReminder',
          args: { ...input, text: t.text, time: t.time },
          level: 'confirm',
          reason: `取消提醒「${t.text}」（${t.time}）`,
        });
        if (!r) return PAUSED;
        if (r.decision === 'stopped') return { error: '使用者已停止' };
        if (r.decision === 'deny') return { error: '使用者拒絕了這個操作，沒有取消' };
        return call('tasks.cancel', { id: input.id });
      },
    }),
  };
}
