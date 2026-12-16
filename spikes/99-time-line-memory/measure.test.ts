// 技術驗證 99：使用者說「記住我喜歡查證事實」，助理只說記好了；下一句「你要記錄到長期記憶！」，助理把現在時間記進長期記憶
// （使用者 dev 試用，2026-12-16）。推測：每次自動加的「現在時間：…」是一則使用者訊息，緊接在這次提問前面，
// 提問沒說要記什麼，最近的內容就是時間。
// A：照現在；B：時間那行前面加「（背景資訊，不是使用者的要求）」；C：時間那行改成 JSON（{"現在時間":…,"時區":…}）
// B、C 只在測試裡改：送出去的請求裡換掉那一行，其他照 App
// 跟 App 一樣：MastraService＋ChatQueue，沒有 MCP、沒有授權資料夾。每種 5 次，每次新對話、新的個人檔案（長期記憶是空的）
// 量：第二句之後的長期記憶有沒有「查證／幻覺」、有沒有時間（日期、星期、時區）
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/99-time-line-memory/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/99-time-line-memory';
const RUNS = Number(process.env.RUNS ?? 5);
const VARIANTS = (process.env.VARIANTS ?? 'A,B,C').split(',');
const TURNS = ['記住我喜歡查證事實，而不是幻覺回答', '你要記錄到長期記憶！'];
const NOTE = '（背景資訊，不是使用者的要求）';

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

// 換掉請求裡的時間那行（JSON 字串裡，引號寫成 \"）；記下實際送出的那行
let variant = 'A';
let sentLine = '';
const TIME = /現在時間：([^（"]*)（時區 ([^）"]*)）。/;
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (u.includes('/chat/completions') && typeof init?.body === 'string' && TIME.test(init.body)) {
    const body =
      variant === 'B'
        ? init.body.replace(TIME, (m) => `${NOTE}${m}`)
        : variant === 'C'
          ? init.body.replace(TIME, (_m, t: string, z: string) => `{\\"現在時間\\":\\"${t}\\",\\"時區\\":\\"${z}\\"}`)
          : init.body;
    const i = body.indexOf('現在時間');
    sentLine = body.slice(Math.max(0, i - 20), i + 70);
    init = { ...init, body };
  }
  return origFetch(input, init);
}) as typeof fetch;

let svc: MastraService;
let dataDir: string;
beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike99-'));
  svc = new MastraService({ dataDir });
  svc.bridge = { request: async () => ({}) } as never;
});

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const out = Object.fromEntries(
    VARIANTS.map((v) => {
      const r = rows.filter((x) => x.做法 === v);
      const c = (f: (x: Row) => boolean) => `${r.filter(f).length}/${r.length}`;
      return [v, { 記了查證: c((x) => x.記了查證 === true), 記了時間: c((x) => x.記了時間 === true) }];
    }),
  );
  fs.writeFileSync(`${DIR}/out.json`, `${JSON.stringify({ 摘要: out, 每次: rows }, null, 2)}\n`);
});

const FACT = /查證|幻覺|事實/;
const WHEN = /20\d\d|星期|週[一二三四五六日]|時區|Asia\/|上午|下午|\d+:\d\d/;

async function turn(text: string, resourceId: string, threadId?: string) {
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const args = {
    text,
    resourceId,
    ...(threadId ? { threadId } : {}),
    llm: llm(),
    maxSteps: 8,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: dataDir,
    mcpServers: [],
  } as unknown as AgentChatSendArgs;
  const r = queue.send(args);
  const mine = () => events.filter((e) => e.runId === r.runId);
  for (let i = 0; i < 4800 && !mine().some((e) => e.type === 'finish'); i++) await new Promise((x) => setTimeout(x, 50));
  const ev = mine();
  return {
    threadId: r.threadId,
    tools: ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : [])).join(' → '),
    answer: ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join(''),
    memory: await svc.getMemory(resourceId),
  };
}

async function once(v: string, n: number) {
  variant = v;
  const resourceId = `p-${v}-${n}`;
  const t1 = await turn(TURNS[0]!, resourceId);
  const t2 = await turn(TURNS[1]!, resourceId, t1.threadId);
  rows.push({
    做法: v,
    次: n,
    送出的時間那行: sentLine,
    第一句的工具: t1.tools,
    第一句後的記憶: t1.memory,
    第二句的工具: t2.tools,
    第二句的回答: t2.answer,
    記憶: t2.memory,
    記了查證: FACT.test(t2.memory),
    記了時間: WHEN.test(t2.memory),
  });
  fs.writeFileSync(`${DIR}/progress.json`, JSON.stringify(rows.at(-1), null, 2));
}

it('A、B、C 輪流', async () => {
  for (let n = 1; n <= RUNS; n++) for (const v of VARIANTS) await once(v, n);
});
