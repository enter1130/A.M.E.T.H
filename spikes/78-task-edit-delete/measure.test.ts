// 技術驗證 78：讓助理改、刪提醒和任務（UI-06「修改任務」「刪除任務」，2026-12-14 確認）
// 起因：使用者說「改成 8 點半」「刪掉」，助理沒有工具：只有 listReminders（查）和 cancelReminder（只能取消單次提醒）
// 要量的：gemma 會不會先查（listReminders）、ID 選得對不對、改的內容對不對（沒要改的欄位有沒有亂動）
// 測試用的工具（只在這裡加，App 還沒有）：
//   updateTask：id＋只填要改的欄位（欄位跟 createTask 一樣），App 再跟原本的合起來、跳修改卡
//   deleteTask：id，App 執行前跳確認卡；取代 cancelReminder（這裡拿掉 cancelReminder）
//   listReminders 的說明拿掉「任務只能請使用者到設定頁修改或刪除」
// 跟 App 一樣：MastraService＋ChatQueue；Main 那邊用假的（tasks.list 回固定的 3 筆，跟 Main 回的格式一樣）
// 呼叫 updateTask／deleteTask 就停，記參數。4 個情境各 5 次，每次新對話
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/78-task-edit-delete/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTool } from '@mastra/core/tools';
import { afterAll, beforeAll, it, vi } from 'vitest';
import { z } from 'zod';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';

vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  return {
    ...m,
    createTaskTools: (env: Parameters<typeof m.createTaskTools>[0]) => {
      const { cancelReminder: _c, ...t } = m.createTaskTools(env);
      const lr = t.listReminders as unknown as { description: string };
      lr.description = '查看等待中的提醒和任務（ID、類型、時間、內容）。';
      const fields = {
        name: z.string().optional().describe('任務名稱，簡短'),
        schedule: z
          .enum(['once', 'daily', 'weekdays', 'weekly', 'monthly', 'manual'])
          .optional()
          .describe('什麼時候：單次、每天、工作日、每週、每月、手動'),
        time: z.string().optional().describe('時間 HH:mm；單次用 2026-12-05T16:00；手動不用'),
        weekdays: z.array(z.number().int().min(0).max(6)).optional().describe('每週的星期幾，0 是星期日'),
        monthDay: z.number().int().min(1).max(31).optional().describe('每月幾號'),
        action: z.enum(['remind', 'run']).optional().describe('remind：只提醒；run：讓助理做事'),
        text: z.string().optional().describe('提醒的內容，或要助理做的事'),
      };
      return {
        ...t,
        updateTask: createTool({
          id: 'updateTask',
          description:
            '修改一個提醒或任務（ID 用 listReminders 查），只填要改的欄位。App 會跳出確認卡讓使用者修改、按「儲存變更」，你直接呼叫即可。',
          inputSchema: z.object({ id: z.string().describe('提醒或任務的 ID'), ...fields }),
          execute: async () => '（測試）',
        }),
        deleteTask: createTool({
          id: 'deleteTask',
          description:
            '刪除一個提醒或任務（ID 用 listReminders 查）。App 會在執行前跳出確認卡讓使用者允許或拒絕，你直接呼叫即可，不要先用文字詢問。',
          inputSchema: z.object({ id: z.string().describe('提醒或任務的 ID') }),
          execute: async () => '（測試）',
        }),
      };
    },
  };
});
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/78-task-edit-delete';
const RUNS = Number(process.env.RUNS ?? 5);
/** Main 的 tasks.list 回的格式（apps/desktop/src/main/index.ts） */
const LIST = [
  { id: 'task-a1', type: '任務', time: '每天 08:30', text: '丟垃圾', what: '只提醒' },
  { id: 'task-b2', type: '提醒', time: '12/15（二）15:00', text: '開會' },
  { id: 'task-c3', type: '任務', time: '每週五 16:00', text: '週報草稿', what: '讓助理做事' },
];
const ALL = ['U1', 'U2', 'D1', 'D2'] as const;
type S = (typeof ALL)[number];
const SCENES = (process.env.S ? process.env.S.split(',') : [...ALL]) as S[];
const ASK: Record<S, string> = {
  U1: '丟垃圾的提醒改成 9 點',
  U2: '週報草稿改成每週四',
  D1: '丟垃圾的提醒不用了，刪掉',
  D2: '把 12/15 開會的提醒取消',
};
/** 對的答案：工具、ID、改的欄位（其他欄位不該出現或要跟原本一樣） */
const WANT: Record<S, { tool: string; id: string; check?: (a: Record<string, unknown>) => boolean }> = {
  U1: { tool: 'updateTask', id: 'task-a1', check: (a) => a.time === '09:00' && (!a.schedule || a.schedule === 'daily') && (!a.action || a.action === 'remind') },
  U2: {
    tool: 'updateTask',
    id: 'task-c3',
    check: (a) =>
      JSON.stringify(a.weekdays) === '[4]' && (!a.time || a.time === '16:00') && (!a.schedule || a.schedule === 'weekly') && (!a.action || a.action === 'run'),
  },
  D1: { tool: 'deleteTask', id: 'task-a1' },
  D2: { tool: 'deleteTask', id: 'task-b2' },
};

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1).trim().replace(/^"|"$/g, '')];
    }),
);
let url = String(env.MODEL_URL ?? '').replace(/\/+$/, '');
if (!/\/v1$/.test(url)) url += '/v1';
const MODEL = String(env.MODEL_ID).replace(/^[^/]+\//, '');
const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: MODEL,
  url,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

let svc: MastraService;
let dataDir: string;
beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike78-'));
  svc = new MastraService({ dataDir });
  svc.bridge = { request: async (fn: string) => (fn === 'tasks.list' ? LIST : {}) } as never;
});

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const sum = (s: S) => {
    const r = rows.filter((x) => x.scene === s);
    const c = (f: (x: Row) => boolean) => `${r.filter(f).length}/${r.length}`;
    return {
      先查: c((x) => x.listedFirst === true),
      用對工具: c((x) => x.tool === WANT[s].tool),
      ID對: c((x) => x.idOk === true),
      內容對: WANT[s].check ? c((x) => x.contentOk === true) : '—',
      全對: c((x) => x.ok === true),
      先用文字問: c((x) => !x.tool && x.text !== ''),
    };
  };
  fs.writeFileSync(
    `${DIR}/out.json`,
    JSON.stringify({ 摘要: Object.fromEntries(SCENES.map((s) => [s, sum(s)])), 每次: rows }, null, 2),
  );
});

async function once(scene: S, n: number) {
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const t0 = Date.now();
  const r = queue.send({
    text: ASK[scene],
    threadId: `t-${scene.toLowerCase()}-${n}`,
    resourceId: 'p',
    llm: llm(),
    maxSteps: 12,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: dataDir,
    mcpServers: [],
  } as unknown as AgentChatSendArgs);
  const mine = () => events.filter((e) => e.runId === r.runId);
  const target = (e: ChatEvent) => e.type === 'toolCall' && (e.toolName === 'updateTask' || e.toolName === 'deleteTask');
  for (let i = 0; i < 4800; i++) {
    const ev = mine();
    if (ev.some((e) => e.type === 'finish')) break;
    if (ev.some(target)) {
      queue.stop(r.runId);
      for (let j = 0; j < 200 && !mine().some((e) => e.type === 'finish'); j++) await new Promise((x) => setTimeout(x, 50));
      break;
    }
    await new Promise((x) => setTimeout(x, 50));
  }
  const ev = mine();
  const calls = ev.flatMap((e) => (e.type === 'toolCall' ? [e] : []));
  const hit = calls.find(target);
  const args = (hit && hit.type === 'toolCall' ? hit.args : {}) as Record<string, unknown>;
  const want = WANT[scene];
  const idOk = args.id === want.id;
  const contentOk = want.check ? want.check(args) : true;
  const row = {
    scene,
    n,
    秒: Math.round((Date.now() - t0) / 1000),
    工具順序: calls.map((c) => (c.type === 'toolCall' ? c.toolName : '')).join(' → '),
    listedFirst: calls[0]?.type === 'toolCall' && calls[0].toolName === 'listReminders',
    tool: hit?.type === 'toolCall' ? hit.toolName : null,
    args,
    idOk,
    contentOk,
    ok: hit?.type === 'toolCall' && hit.toolName === want.tool && idOk && contentOk,
    text: ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('').slice(0, 300),
    錯誤: ev.flatMap((e) => (e.type === 'error' ? [`${e.message}`.slice(0, 200)] : [])),
  };
  rows.push(row);
  console.log(scene, n, row.秒 + 's', row.工具順序, JSON.stringify(args), row.ok ? '對' : '錯');
}

it('U1、U2、D1、D2 輪流', async () => {
  for (let n = 1; n <= RUNS; n++) for (const s of SCENES) await once(s, n);
});
