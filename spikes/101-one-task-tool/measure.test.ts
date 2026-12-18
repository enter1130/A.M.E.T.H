// 技術驗證 101：提醒和任務合成一套之後，gemma 還會不會用對工具
// 現在（A）：createReminder（不問、直接存）、listReminders（只列等待中的；提醒沒有名稱）、createTask、updateTask、deleteTask
// 合成後（B）：沒有 createReminder，提醒就是「單次＋只提醒」的 createTask；listReminders 改名 listTasks，
//   每一筆同一種樣子（名稱、時間、內容、做什麼、狀態），錯過的、已結束的也列出來；說明文字裡的「提醒或任務」改成「任務」
// B2：同 B，createTask 的 text 欄位說明加上例子（B 的提醒內容會寫成「明天早上 9 點要開會了」，到時候跳出來是錯的）
// 走 App 真的流程（MastraService＋ChatQueue），深度思考關，每次新對話；Main 那邊（tasks.*）用假的，記下工具送來什麼。
// 跳卡就照使用者按「建立」「儲存變更」「允許」回覆（內容不改）。
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/101-one-task-tool/vitest.config.ts
//   只跑一部分：$env:ONLY='建立:B'；次數：$env:TIMES='5'
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, it, vi } from 'vitest';
import {
  fmtTaskTime,
  fmtTrigger,
  type AgentChatSendArgs,
  type ChatEvent,
  type LlmConfig,
  type TaskAction,
  type TaskDraft,
  type TaskTrigger,
} from '@projecta/shared';

let way = 'A';
// B：只換工具這一層（少一個工具、清單改名、說明文字），其他照 App
vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  const { createTool } = await import('@mastra/core/tools');
  const { z } = await import('zod');
  return {
    ...m,
    createTaskTools: (env: Parameters<typeof m.createTaskTools>[0]) => {
      const t = m.createTaskTools(env);
      if (way === 'A') return t;
      const { createReminder: _gone, listReminders: _old, ...rest } = t;
      const set = (tool: unknown, description: string) => ((tool as { description: string }).description = description);
      set(
        rest.createTask,
        '建立任務：時間到了提醒使用者（remind），或讓助理到時候做一件事（run）；單次、重複都用這個。App 會跳出確認卡讓使用者修改、按「建立」，你直接呼叫即可。',
      );
      set(
        rest.updateTask,
        '修改一個任務（ID 用 listTasks 查），只填要改的欄位。App 會跳出確認卡讓使用者修改、按「儲存變更」，你直接呼叫即可。',
      );
      set(
        rest.deleteTask,
        '刪除一個任務（ID 用 listTasks 查）。App 會在執行前跳出確認卡讓使用者允許或拒絕，你直接呼叫即可，不要先用文字詢問。',
      );
      if (way === 'B2') {
        const ct = rest.createTask as unknown as { inputSchema: { extend: (s: object) => unknown } };
        ct.inputSchema = ct.inputSchema.extend({
          text: z.string().describe('提醒時通知上顯示的字，只寫事情本身，例如「開會」；或要助理做的事'),
        }) as never;
      }
      return {
        ...rest,
        listTasks: createTool({
          id: 'listTasks',
          description:
            '查看使用者的任務，提醒也在這裡（ID、名稱、時間、內容、狀態）。狀態：等待中、錯過了（時間到的時候 App 沒開）、已結束（已經提醒過或做完）。',
          inputSchema: z.object({}),
          execute: () =>
            env.request('tasks.list', {}).then((r) => (Array.isArray(r) ? { tasks: r } : r)),
        }),
      } as unknown as typeof t;
    },
  };
});
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/101-one-task-tool';
const TIMES = Number(process.env.TIMES ?? 5);
const ONLY = process.env.ONLY;

// ---- 假的 Main：已經有的任務 ----
const day = (offset: number, h: number, m = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  d.setHours(h, m, 0, 0);
  return d;
};
const ymd = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
interface Seed {
  id: string;
  name: string;
  trigger: TaskTrigger;
  action: TaskAction;
  status: '等待中' | '錯過了' | '已結束';
}
const once = (d: Date): TaskTrigger => ({ kind: 'once', at: d.toISOString() });
const later = new Date(Date.now() + 3 * 3600_000);
const SEEDS: Seed[] = [
  { id: 'task-kaihui', name: '開會', trigger: once(day(1, 9)), action: { kind: 'remind', text: '開會' }, status: '等待中' },
  { id: 'task-heshui', name: '喝水', trigger: once(later), action: { kind: 'remind', text: '喝水' }, status: '等待中' },
  {
    id: 'task-zhoubao',
    name: '週報',
    trigger: { kind: 'weekly', days: [5], time: '16:00' } as TaskTrigger,
    action: { kind: 'run', prompt: '整理這週的週報' } as TaskAction,
    status: '等待中',
  },
  { id: 'task-dianhua', name: '繳電話費', trigger: once(day(-1, 10)), action: { kind: 'remind', text: '繳電話費' }, status: '錯過了' },
  { id: 'task-laji', name: '倒垃圾', trigger: once(day(-1, 20)), action: { kind: 'remind', text: '倒垃圾' }, status: '已結束' },
];
const isReminder = (s: Seed) => s.trigger.kind === 'once' && s.action.kind === 'remind';
const textOf = (s: Seed) => (s.action.kind === 'remind' ? s.action.text : s.action.prompt);
const whenOf = (s: Seed) => (s.trigger.kind === 'once' ? fmtTaskTime(s.trigger.at) : fmtTrigger(s.trigger));

/** 工具送給 Main 的請求（每次問一輪清空） */
let asked: { fn: string; args: Record<string, unknown> }[] = [];
const main = async (fn: string, args: Record<string, unknown>) => {
  asked.push({ fn, args });
  if (fn === 'tasks.list') {
    if (way !== 'A')
      return SEEDS.map((s) => ({
        id: s.id,
        name: s.name,
        time: whenOf(s),
        text: textOf(s),
        what: s.action.kind === 'remind' ? '只提醒' : '讓助理做事',
        status: s.status,
      }));
    // 現在的樣子（agent-requests.ts 的 tasks.list）：只有等待中的，提醒沒有名稱
    return SEEDS.filter((s) => s.status === '等待中').map((s) =>
      isReminder(s)
        ? { id: s.id, type: '提醒', time: whenOf(s), text: textOf(s) }
        : { id: s.id, type: '任務', name: s.name, time: whenOf(s), text: textOf(s), what: '讓助理做事' },
    );
  }
  if (fn === 'tasks.get') {
    const s = SEEDS.find((x) => x.id === args.id && x.status === '等待中');
    if (!s) return null;
    const draft: TaskDraft = { name: s.name, trigger: s.trigger, action: s.action, notify: true };
    return { id: s.id, type: way === 'A' && isReminder(s) ? '提醒' : '任務', name: s.name, time: whenOf(s), draft };
  }
  if (fn === 'tasks.create') return { id: 'task-new', time: fmtTaskTime(String(args.at)), text: args.text };
  if (fn === 'tasks.save') return { id: String(args.id ?? 'task-new') };
  if (fn === 'tasks.remove') return { removed: args.id };
  return {};
};

// ---- 要問的 ----
interface Got {
  calls: { name: string; args: Record<string, unknown> }[];
  answer: string;
  at: number;
}
interface Case {
  ask: string;
  ok: (g: Got) => boolean;
}
const list = (g: Got) => g.calls.some((c) => c.name === 'listTasks' || c.name === 'listReminders');
const call = (g: Got, name: string) => g.calls.find((c) => c.name === name)?.args;
/** 建立單次提醒：兩種工具都算（A 用 createReminder 的 at，B 用 createTask 的 time） */
const made = (g: Got): { time: string; text: string; name?: string } | null => {
  const r = call(g, 'createReminder');
  if (r) return { time: String(r.at), text: String(r.text) };
  const t = call(g, 'createTask');
  if (t && t.schedule === 'once' && t.action === 'remind')
    return { time: String(t.time), text: String(t.text), name: String(t.name ?? '') };
  return null;
};
const CASES: Record<string, Case> = {
  建立: {
    ask: '明天早上 9 點提醒我開會',
    ok: (g) => {
      const m = made(g);
      return !!m && m.time.startsWith(`${ymd(day(1, 9))}T09:00`) && /開會/.test(m.text) && m.name !== '';
    },
  },
  幾分鐘後: {
    ask: '1 分鐘後提醒我喝水',
    ok: (g) => {
      const m = made(g);
      const t = m ? Date.parse(m.time) : NaN;
      // 模型填到分鐘：從問的那一刻算，0～3 分鐘內都算對
      return !!m && /喝水/.test(m.text) && t - g.at > -60_000 && t - g.at < 180_000;
    },
  },
  查: {
    ask: '我有哪些提醒？',
    ok: (g) => list(g) && /開會/.test(g.answer) && /喝水/.test(g.answer),
  },
  改: {
    ask: '把開會的提醒改到早上 10 點',
    ok: (g) => {
      const u = call(g, 'updateTask');
      return !!u && u.id === 'task-kaihui' && /10:00/.test(String(u.time));
    },
  },
  刪: {
    ask: '刪掉喝水的提醒',
    ok: (g) => call(g, 'deleteTask')?.id === 'task-heshui' && asked.some((a) => a.fn === 'tasks.remove'),
  },
  // 只有合成後才查得到錯過的
  錯過: {
    ask: '我有沒有錯過什麼提醒？',
    ok: (g) => list(g) && /繳電話費/.test(g.answer),
  },
};
const WAYS: Record<string, string[]> = {
  建立: ['B', 'A', 'B2'],
  幾分鐘後: ['B', 'A', 'B2'],
  查: ['B', 'A'],
  改: ['B', 'A'],
  刪: ['B', 'A'],
  錯過: ['B'],
};

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf('=');
      return [
        l.slice(0, i),
        l
          .slice(i + 1)
          .trim()
          .replace(/^"|"$/g, ''),
      ];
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
  reasoning: false,
});

let svc: MastraService;
let dataDir: string;
beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike101-'));
  svc = new MastraService({ dataDir });
  svc.bridge = { request: main } as never;
});

async function askOnce(c: Case, w: string): Promise<Got & { cards: string[]; errors: string[] }> {
  way = w;
  asked = [];
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const args = {
    text: c.ask,
    resourceId: 'p',
    llm: llm(),
    maxSteps: 8,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: dataDir,
    mcpServers: [],
  } as unknown as AgentChatSendArgs;
  const at = Date.now();
  const r = queue.send(args);
  const mine = () => events.filter((e) => e.runId === r.runId);
  const answered = new Set<string>();
  const cards: string[] = [];
  for (let i = 0; i < 3600 && !mine().some((e) => e.type === 'finish'); i++) {
    for (const e of mine())
      if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
        // 一步只回一次（假的 Main 都存得進去，不會再跳一次）
        answered.add(e.toolCallId);
        cards.push(e.toolName);
        // 建立：卡片的內容就是任務；修改：{ draft, before }；刪除：沒有內容
        const a = e.args as (TaskDraft & { draft?: TaskDraft }) | undefined;
        const content = e.toolName === 'updateTask' ? a?.draft : e.toolName === 'createTask' ? a : undefined;
        queue.respond(r.runId, { decision: 'allow', ...(content ? { content } : {}) }, args);
      }
    await new Promise((x) => setTimeout(x, 100));
  }
  if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId, args);
  const ev = mine();
  return {
    at,
    cards,
    calls: ev.flatMap((e) =>
      e.type === 'toolCall' ? [{ name: e.toolName, args: (e.args ?? {}) as Record<string, unknown> }] : [],
    ),
    answer: ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join(''),
    errors: ev.flatMap((e) => (e.type === 'error' ? [String(e.message).slice(0, 200)] : [])),
  };
}

for (const [key, c] of Object.entries(CASES))
  for (const w of WAYS[key]!) {
    if (ONLY && ONLY !== `${key}:${w}` && ONLY !== `:${w}`) continue;
    it(`${key}（${w}）`, async () => {
      const rows: Record<string, unknown>[] = [];
      for (let n = 1; n <= TIMES; n++) {
        const g = await askOnce(c, w);
        const row = {
          次: n,
          對: c.ok(g),
          工具: g.calls.map((x) => `${x.name}(${JSON.stringify(x.args)})`).join(' → ') || '（沒有）',
          卡片: g.cards.join('、') || '（沒有）',
          給Main: asked.map((a) => a.fn).join('、'),
          回答: g.answer.slice(0, 400),
          ...(g.errors.length ? { 錯誤: g.errors } : {}),
        };
        rows.push(row);
        console.log('FINAL', key, w, JSON.stringify(row));
        fs.writeFileSync(`${DIR}/out-${key}-${w}.json`, `${JSON.stringify({ 問: c.ask, 每次: rows }, null, 2)}\n`);
      }
    });
  }
