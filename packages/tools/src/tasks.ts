// 提醒的 3 個工具（docs/07 §5.3、§5.4）：保存和計時在 Main，工具經 03 §3.7 向 Main 發請求
// 建立、查看是安全；取消要確認（避免取消錯的那一筆），確認卡顯示內容和時間
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import type { FileToolEnv, GateResult } from './files.js';

export interface TaskToolEnv {
  signal: AbortSignal;
  ask: FileToolEnv['ask'];
  /** 向 Main 發請求（tasks.create / list / cancel）；Agent 附上個人檔案和對話 */
  request(fn: 'tasks.create' | 'tasks.list' | 'tasks.cancel', args: Record<string, unknown>): Promise<unknown>;
}

export const TASK_TOOL_LEVELS = {
  createReminder: 'safe',
  listReminders: 'safe',
  cancelReminder: 'confirm',
} as const;

type Pending = { id: string; time: string; text: string };
const toolCallIdOf = (ctx: unknown) => String((ctx as { agent?: { toolCallId?: string } })?.agent?.toolCallId ?? '');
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
      description: '查看等待中的提醒（ID、時間、內容）。',
      inputSchema: z.object({}),
      execute: () => call('tasks.list', {}).then((r) => (Array.isArray(r) ? { reminders: r } : r)),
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
        const d: GateResult = await env.ask({
          toolCallId: toolCallIdOf(ctx),
          toolName: 'cancelReminder',
          args: { ...input, text: t.text, time: t.time },
          level: 'confirm',
          reason: `取消提醒「${t.text}」（${t.time}）`,
        });
        if (d === 'stopped') return { error: '使用者已停止' };
        if (d === 'deny') return { error: '使用者拒絕了這個操作，沒有取消' };
        return call('tasks.cancel', { id: input.id });
      },
    }),
  };
}
