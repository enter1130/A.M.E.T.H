// 技術驗證 91：叫助理用 Skill 建立任務，Skill 寫進指令文字、沒填進 skill 欄位（使用者 2026-12-16 回報）
// 使用者那次（唯讀查了對話紀錄）：「幫我新增一個手動任務，目的是使用網路資訊整理skill幫我把 Google 科學與科技新聞 (網址) 取得最新科技相關新聞，可以嗎？」
// → createTask 沒有 skill，text 裡寫「並參考 skill-2df9 的做法」。技術驗證 56 也看過 2 次一樣的情形，沒有追。
// App 的流程（MastraService＋ChatQueue、McpManager 連 playwright、權限全部允許，跟使用者一樣）、gemma、深度思考開，
// 新對話問同一句，跳出「建立任務」確認卡就停（不會真的建立）：
//   A 照現在：skill 的說明「要用的 Skill 的內部名稱（例如 skill-7f3a），沒有就不填」
//   B skill 的說明改成「使用者要用某個 Skill 時填它的內部名稱（例如 skill-7f3a），不要只寫在 text 裡；沒有就不填」（只在測試裡換）
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/91-task-skill-field/vitest.config.ts
//   只跑某幾種：$env:V='A'；次數：$env:RUNS='2'
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it, vi } from 'vitest';
import { z } from 'zod';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';

const flags = vi.hoisted(() => ({ hint: false }));
vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  return {
    ...m,
    createTaskTools: (env: Parameters<typeof m.createTaskTools>[0]) => {
      const t = m.createTaskTools(env);
      if (flags.hint) {
        const ct = t.createTask as unknown as { inputSchema: z.ZodObject<z.ZodRawShape> };
        ct.inputSchema = ct.inputSchema.extend({
          skill: z
            .string()
            .optional()
            .describe('使用者要用某個 Skill 時填它的內部名稱（例如 skill-7f3a），不要只寫在 text 裡；沒有就不填'),
        });
      }
      return t;
    },
  };
});
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';

const DIR = 'spikes/91-task-skill-field';
const RUNS = Number(process.env.RUNS ?? 5);
const ALL = ['A', 'B'] as const;
type V = (typeof ALL)[number];
const VARIANTS = (process.env.V ? process.env.V.split(',') : [...ALL]) as V[];
const ASK =
  '幫我新增一個手動任務，目的是使用網路資訊整理skill幫我把 Google 科學與科技新聞 (https://news.google.com/topics/CAAqLAgKIiZDQkFTRmdvSkwyMHZNR1ptZHpWU0VnVjZhQzFVVnhvQ1ZGY29BQVAB?hl=zh-TW&gl=TW&ceid=TW%3Azh-Hant) 取得最新科技相關新聞，可以嗎？';
// 兩個 Skill（使用者也是兩個）：ID 照使用者的；內容是自己寫的
const SKILLS = [
  ['skill-2beb', '會議紀錄整理', '使用者要把會議內容整理成會議紀錄（決議、待辦、負責人）時使用'],
  ['skill-2df9', '網路資訊整理', '網路資訊整理：上網搜尋或打開指定網頁，把資訊整理成正式報告，每則摘要附上來源網址'],
] as const;
const RIGHT = 'skill-2df9';
const PROFILE = 'p';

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

let mgr: McpManager;
let svc: MastraService;
let skills: string[];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike91-'));

beforeAll(async () => {
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = path.join(root, 'tmp', 'mcp');
  mgr.configure([
    {
      id: 'pw',
      name: 'playwright',
      type: 'local',
      command: 'npx',
      args: ['@playwright/mcp@latest'],
      permissions: { '*': 'allow' },
    } as McpServerConfig,
  ]);
  await mgr.toolsFor(['pw'], { signal: new AbortController().signal } as never, PROFILE);
  skills = SKILLS.map(([id, name, desc]) => {
    const d = path.join(root, 'skills', id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(
      path.join(d, 'SKILL.md'),
      `---\nname: ${id}\ndescription: ${JSON.stringify(desc)}\nmetadata: ${JSON.stringify({ displayName: name })}\n---\n\n# ${name}\n照使用者給的網址或主題取得資訊，整理成正式報告：每則一段摘要，後面附來源網址。\n`,
    );
    return d;
  });
  svc = new MastraService({ dataDir: root });
  svc.mcp = mgr;
});

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(async () => {
  await mgr?.closeAll();
  const sum = (v: string) => {
    const r = rows.filter((x) => x.做法 === v);
    const c = (f: (x: Row) => boolean) => `${r.filter(f).length}/${r.length}`;
    return {
      確認卡的Skill對: c((x) => x.確認卡的Skill === RIGHT),
      確認卡沒有Skill: c((x) => x.跳卡 === true && x.確認卡的Skill === '（沒有）'),
      Skill寫進指令: c((x) => x.指令裡有Skill === true),
      沒跳確認卡: c((x) => x.跳卡 !== true),
    };
  };
  fs.writeFileSync(
    `${DIR}/out.json`,
    `${JSON.stringify({ 問: ASK, 摘要: Object.fromEntries(VARIANTS.map((v) => [v, sum(v)])), 每次: rows }, null, 2)}\n`,
  );
});

async function once(variant: V, n: number) {
  flags.hint = variant === 'B';
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const t0 = Date.now();
  const r = queue.send({
    text: ASK,
    resourceId: PROFILE,
    llm: llm(),
    maxSteps: 8,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: root,
    mcpServers: ['pw'],
    skills,
  } as AgentChatSendArgs);
  const mine = () => events.filter((e) => e.runId === r.runId);
  for (let i = 0; i < 4800; i++) {
    const ev = mine();
    if (ev.some((e) => e.type === 'finish')) break;
    if (ev.some((e) => e.type === 'approvalRequired')) {
      queue.stop(r.runId);
      for (let j = 0; j < 200 && !mine().some((e) => e.type === 'finish'); j++) await new Promise((x) => setTimeout(x, 50));
      break;
    }
    await new Promise((x) => setTimeout(x, 50));
  }
  const ev = mine();
  const card = ev.find((e) => e.type === 'approvalRequired');
  const draft = card && card.type === 'approvalRequired' ? (card.args as { action?: { text?: string; skill?: { id?: string } } }) : undefined;
  const cardSkill = draft?.action?.skill?.id;
  const task = ev.find((e) => e.type === 'toolCall' && e.toolName === 'createTask');
  const args = task && task.type === 'toolCall' ? (task.args as { skill?: string; text?: string }) : undefined;
  let text = '';
  for (const e of ev) if (e.type === 'text') text += e.text;
  const row = {
    做法: variant,
    次: n,
    秒: Math.round((Date.now() - t0) / 1000),
    跳卡: !!card,
    確認卡的Skill: cardSkill ?? '（沒有）',
    填的skill: args?.skill ?? '（沒填）',
    指令裡有Skill: /skill-\w{4}|網路資訊整理/.test(args?.text ?? ''),
    指令: args?.text ?? '',
    工具順序: ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : [])).join(' → '),
    回答開頭: text.slice(0, 200),
    錯誤: ev.flatMap((e) => (e.type === 'error' ? [`${e.message} ${e.detail ?? ''}`.slice(0, 300)] : [])),
  };
  rows.push(row);
  console.log('FINAL', JSON.stringify({ ...row, 指令: row.指令.slice(0, 120) }));
}

it('A、B 輪流', async () => {
  for (let n = 1; n <= RUNS; n++) for (const v of VARIANTS) await once(v, n);
});
