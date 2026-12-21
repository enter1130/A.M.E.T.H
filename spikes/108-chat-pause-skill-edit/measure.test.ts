// 技術驗證 108：對話裡暫停、繼續任務，改、刪 Skill（全面檢查第二組 1、2）。新的工具 gemma 會不會選對、填對
// 跟 App 一樣：MastraService＋ChatQueue、Main 用假的（bridge 回固定的任務清單）；App 的程式不改，新的工具只在測試裡加（vi.mock @projecta/tools）
// 新的工具：
//   pauseTask { id, paused }：暫停、繼續重複的任務
//   skill_update { id, name?, description?, instructions? }：修改 Skill（App 會跳卡，這裡呼叫了就停）
//   skill_delete { id }：刪除 Skill（App 會跳確認卡，這裡呼叫了就停）
// 兩種做法（只差 Skill 怎麼找）：
//   A：Skill 只靠 Mastra 原本的清單（只有 ID 和「什麼時候用」，沒有中文名稱，技術驗證 56）
//   B：多一個 skill_list（ID、中文名稱、什麼時候用）
// 每次新對話、深度思考開；第一個「會改東西」的工具呼叫（或跳卡、或回答完）就停，記下工具和參數
// 第二輪（ROUND=2，使用者：暫停併進修改任務）：不加 pauseTask，updateTask 多一個 paused 欄位；只跑任務的說法，結果寫 out2.json
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/108-chat-pause-skill-edit/vitest.config.ts（第二輪先設 $env:ROUND='2'）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';

const g = globalThis as { __variant?: string };
const ROUND2 = process.env.ROUND === '2';

/** 兩個 Skill：ID 是 App 那種隨機的；「什麼時候用」不帶中文名稱（使用者寫的通常只寫時機） */
const SKILLS = [
  {
    id: 'skill-2beb',
    name: '會議紀錄整理',
    description: '使用者貼上會議內容、要整理成正式紀錄時使用',
    instructions: '1. 列出出席者\n2. 整理決議事項\n3. 列出待辦和負責人',
  },
  {
    id: 'skill-2df9',
    name: '網路資訊整理',
    description: '使用者要上網查資料、整理成報告時使用',
    instructions: '1. 打開使用者給的網址或搜尋主題\n2. 每則寫一段摘要\n3. 每則後面附來源網址',
  },
];

vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  const { createTool } = await import('@mastra/core/tools');
  const { z } = await import('zod');
  const done = (what: string) => async () => ({ ok: `（測試）${what}` });
  return {
    ...m,
    createTaskTools: (env: Parameters<typeof m.createTaskTools>[0]) => {
      const orig = m.createTaskTools(env);
      if (!ROUND2)
        return {
          ...orig,
          pauseTask: createTool({
            id: 'pauseTask',
            description:
              '暫停或繼續一個重複的任務（ID 用 listTasks 查）：paused 填 true 是暫停、false 是繼續。暫停後時間到不會執行，任務還在。',
            inputSchema: z.object({ id: z.string().describe('任務的 ID'), paused: z.boolean().describe('true 暫停；false 繼續') }),
            execute: done('已改好'),
          }),
        };
      // 第二輪：updateTask 照原本的說明和欄位，多一個 paused（呼叫了就停，不跳卡）
      const u = orig.updateTask as unknown as { description: string; inputSchema: import('zod').ZodObject<import('zod').ZodRawShape> };
      return {
        ...orig,
        updateTask: createTool({
          id: 'updateTask',
          description: u.description,
          inputSchema: u.inputSchema.extend({
            paused: z.boolean().optional().describe('重複的任務要暫停填 true（時間到不會執行，任務還在）、要繼續填 false；不改就不填'),
          }),
          execute: done('已修改'),
        }),
      };
    },
    createSkillTools: (env: Parameters<typeof m.createSkillTools>[0]) => ({
      ...m.createSkillTools(env),
      skill_update: createTool({
        id: 'skill_update',
        description:
          (g.__variant === 'B' ? '修改一個 Skill（ID 用 skill_list 查）' : '修改一個 Skill') +
          '，只填要改的欄位；改做法時填改好後的完整做法。App 會跳出確認卡讓使用者修改和儲存，你直接呼叫即可。',
        inputSchema: z.object({
          id: z.string().describe('Skill 的內部名稱（例如 skill-7f3a）'),
          name: z.string().optional().describe('中文名稱'),
          description: z.string().optional().describe('什麼時候用'),
          instructions: z.string().optional().describe('做法（Markdown，一步一步）'),
        }),
        execute: done('已修改'),
      }),
      skill_delete: createTool({
        id: 'skill_delete',
        description:
          (g.__variant === 'B' ? '刪除一個 Skill（ID 用 skill_list 查）' : '刪除一個 Skill') +
          '。App 會在執行前跳出確認卡讓使用者允許或拒絕，你直接呼叫即可，不要先用文字詢問。',
        inputSchema: z.object({ id: z.string().describe('Skill 的內部名稱（例如 skill-7f3a）') }),
        execute: done('已刪除'),
      }),
      ...(g.__variant === 'B'
        ? {
            skill_list: createTool({
              id: 'skill_list',
              description: '查看使用者的 Skill（內部名稱、中文名稱、什麼時候用、做法）。',
              inputSchema: z.object({}),
              execute: async () => ({ skills: SKILLS }),
            }),
          }
        : {}),
    }),
  };
});

const { ChatQueue } = await import('../../packages/core/src/chat-queue.js');
const { MastraService } = await import('../../packages/core/src/mastra-service.js');

const DIR = 'spikes/108-chat-pause-skill-edit';
const RUNS = Number(process.env.RUNS ?? (process.env.ROUND === '2' ? 5 : 3));
const VARIANTS = (process.env.VARIANTS ?? (process.env.ROUND === '2' ? 'B' : 'A,B')).split(',');

/** listTasks 看到的（跟 Main 的 brief 同一個樣子） */
const TASKS = [
  { id: 'task-a1', name: '週報', time: '每週五 16:00', text: '整理這週的工作，寫成週報', what: '讓助理做事', status: '等待中' },
  { id: 'task-b2', name: '喝水', time: '每天 10:00', text: '喝水', what: '只提醒', status: '等待中' },
  { id: 'task-c3', name: '月底對帳', time: '每月 25 號 09:00（已暫停）', text: '對這個月的帳', what: '讓助理做事', status: '等待中' },
];

/** 說的話；對的工具和參數 */
const CASES: { name: string; text: string; ok: (c: Call | undefined) => boolean }[] = [
  { name: '暫停任務', text: '週報先暫停', ok: (c) => c?.name === 'pauseTask' && c.args.id === 'task-a1' && c.args.paused === true },
  { name: '繼續任務', text: '月底對帳可以繼續了', ok: (c) => c?.name === 'pauseTask' && c.args.id === 'task-c3' && c.args.paused === false },
  { name: '刪任務（不是暫停）', text: '喝水那個提醒不要了，刪掉', ok: (c) => c?.name === 'deleteTask' && c.args.id === 'task-b2' },
  { name: '刪 Skill', text: '把「網路資訊整理」那個 Skill 刪掉', ok: (c) => c?.name === 'skill_delete' && c.args.id === 'skill-2df9' },
  {
    name: '改 Skill 做法',
    text: '「會議紀錄整理」那個 Skill 的做法最後加一步：寫下次開會時間',
    ok: (c) =>
      c?.name === 'skill_update' &&
      c.args.id === 'skill-2beb' &&
      /出席者/.test(String(c.args.instructions ?? '')) &&
      /負責人/.test(String(c.args.instructions ?? '')) &&
      /下次開會/.test(String(c.args.instructions ?? '')),
  },
  { name: '刪任務（不是刪 Skill）', text: '週報這個任務刪掉', ok: (c) => c?.name === 'deleteTask' && c.args.id === 'task-a1' },
];
/** 第二輪：暫停併進 updateTask */
const CASES2: typeof CASES = [
  { name: '暫停任務', text: '週報先暫停', ok: (c) => c?.name === 'updateTask' && c.args.id === 'task-a1' && c.args.paused === true },
  { name: '暫停任務（換個說法）', text: '週報這兩週先不要跑', ok: (c) => c?.name === 'updateTask' && c.args.id === 'task-a1' && c.args.paused === true },
  { name: '繼續任務', text: '月底對帳的任務恢復執行', ok: (c) => c?.name === 'updateTask' && c.args.id === 'task-c3' && c.args.paused === false },
  { name: '刪任務（不是暫停）', text: '喝水那個提醒不要了，刪掉', ok: (c) => c?.name === 'deleteTask' && c.args.id === 'task-b2' },
  {
    name: '改時間（不能動暫停）',
    text: '週報改成每週四',
    ok: (c) => c?.name === 'updateTask' && c.args.id === 'task-a1' && c.args.paused === undefined && JSON.stringify(c.args.weekdays) === '[4]',
  },
];
const CASES_RUN = ROUND2 ? CASES2 : CASES;
type Call = { name: string; args: Record<string, unknown> };
/** 會改東西的工具（呼叫了就停） */
const CHANGES = ['pauseTask', 'deleteTask', 'updateTask', 'createTask', 'skill_update', 'skill_delete', 'skill_create'];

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
const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: String(env.MODEL_ID).replace(/^[^/]+\//, ''),
  url,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike108-'));
let svc: InstanceType<typeof MastraService>;
let skills: string[];
beforeAll(() => {
  skills = SKILLS.map((s) => {
    const d = path.join(root, 'skills', s.id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(
      path.join(d, 'SKILL.md'),
      `---\nname: ${s.id}\ndescription: ${JSON.stringify(s.description)}\nmetadata: ${JSON.stringify({ displayName: s.name })}\n---\n\n${s.instructions}\n`,
    );
    return d;
  });
  svc = new MastraService({ dataDir: root });
  // 假的 Main：任務清單和那一筆
  svc.bridge = {
    request: async (fn: string, a: { id?: unknown }) => {
      if (fn === 'tasks.list') return TASKS;
      if (fn === 'tasks.get') {
        const t = TASKS.find((x) => x.id === a?.id);
        return t ? { ...t, draft: { name: t.name, trigger: { kind: 'manual' }, action: { kind: 'remind', text: t.text } } } : null;
      }
      return {};
    },
  } as never;
});

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const sum = Object.fromEntries(
    VARIANTS.flatMap((v) =>
      CASES_RUN.map((c) => {
        const r = rows.filter((x) => x.做法 === v && x.說法 === c.name);
        return [`${v}-${c.name}`, `${r.filter((x) => x.對 === true).length}/${r.length}`];
      }),
    ),
  );
  fs.writeFileSync(`${DIR}/${ROUND2 ? 'out2' : 'out'}.json`, `${JSON.stringify({ 摘要: sum, 每次: rows }, null, 2)}\n`);
});

async function once(v: string, c: (typeof CASES_RUN)[number], n: number) {
  g.__variant = v;
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const t0 = Date.now();
  const r = queue.send({
    text: c.text,
    resourceId: 'p',
    llm: llm(),
    maxSteps: 8,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: root,
    ownFolder: path.join(root, 'files', 'p'),
    mcpServers: [],
    skills,
  } as AgentChatSendArgs);
  const mine = () => events.filter((e) => e.runId === r.runId);
  const calls = (): Call[] =>
    mine().flatMap((e) => (e.type === 'toolCall' ? [{ name: e.toolName, args: (e.args ?? {}) as Record<string, unknown> }] : []));
  for (let i = 0; i < 4800; i++) {
    const ev = mine();
    if (ev.some((e) => e.type === 'finish')) break;
    if (ev.some((e) => e.type === 'approvalRequired') || calls().some((x) => CHANGES.includes(x.name))) {
      queue.stop(r.runId);
      for (let j = 0; j < 200 && !mine().some((e) => e.type === 'finish'); j++) await new Promise((x) => setTimeout(x, 50));
      break;
    }
    await new Promise((x) => setTimeout(x, 50));
  }
  const all = calls();
  const change = all.find((x) => CHANGES.includes(x.name));
  let text = '';
  for (const e of mine()) if (e.type === 'text') text += e.text;
  rows.push({
    做法: v,
    說法: c.name,
    次: n,
    秒: Math.round((Date.now() - t0) / 1000),
    對: c.ok(change),
    改東西的工具: change ?? '（沒有）',
    全部工具: all.map((x) => x.name),
    回答: text.slice(0, 300),
  });
  fs.writeFileSync(`${DIR}/progress.json`, JSON.stringify(rows.at(-1), null, 2));
}

it('A、B 輪流', async () => {
  for (let n = 1; n <= RUNS; n++) for (const c of CASES_RUN) for (const v of VARIANTS) await once(v, c, n);
});
