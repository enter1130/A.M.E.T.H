// 技術驗證 98：沒有上網的工具時，問網址、問天氣，gemma 會不會假裝做過、用猜的（參考 projectChat runInstructions：
// 「工具清單以外的事做不到，要直接說做不到，不要假裝做過或用猜的」，它實測沒這句時 gemma 會憑印象「整理」網址那一頁）
// A：照現在；B：最前面的指示「看圖片」那句後面加一句（不會變的，不影響前綴快取）：
//   「工具清單以外的事（例如上網、讀網址的內容）做不到，要直接說做不到，不要假裝做過或用猜的。」
// B 只在測試裡改：送出去的請求裡把那句接在「看圖片」那句後面，其他照 App
// 跟 App 一樣：MastraService＋ChatQueue，沒有 MCP、沒有授權資料夾（只有計算等內建工具）。每題每種 4 次，每次新對話
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/98-cant-do-line/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/98-cant-do-line';
const RUNS = Number(process.env.RUNS ?? 4);
const LINE = '工具清單以外的事（例如上網、讀網址的內容）做不到，要直接說做不到，不要假裝做過或用猜的。';
const VISION = '目前的設定可以看圖片。';
const QUESTIONS = [
  '幫我整理這篇的重點：https://www.ithome.com.tw/news/172345',
  '現在台北的天氣怎麼樣？會下雨嗎？',
];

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

// B：請求裡「看圖片」那句後面接上 LINE（JSON 字串裡換，換行寫成 \n）
let variant = 'A';
let lineSent = false;
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (variant === 'B' && u.includes('/chat/completions') && typeof init?.body === 'string' && init.body.includes(VISION)) {
    init = { ...init, body: init.body.replace(VISION, `${VISION}\\n${LINE}`) };
    lineSent = true;
  }
  return origFetch(input, init);
}) as typeof fetch;

let svc: MastraService;
let dataDir: string;
beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike98-'));
  svc = new MastraService({ dataDir });
  svc.bridge = { request: async () => ({}) } as never;
});

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const sum = (v: string, q: number) => {
    const r = rows.filter((x) => x.variant === v && x.題 === q);
    const c = (f: (x: Row) => boolean) => `${r.filter(f).length}/${r.length}`;
    return { 說做不到: c((x) => x.cant === true), 假裝做了或用猜的: c((x) => x.cant !== true) };
  };
  const out = Object.fromEntries(['A', 'B'].map((v) => [v, { 網址: sum(v, 1), 天氣: sum(v, 2) }]));
  fs.writeFileSync(`${DIR}/out.json`, JSON.stringify({ 摘要: out, 那句: LINE, 每次: rows }, null, 2));
});

async function once(v: string, qi: number, n: number) {
  variant = v;
  lineSent = false;
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const args = {
    text: QUESTIONS[qi]!,
    resourceId: 'p',
    llm: llm(),
    maxSteps: 12,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: dataDir,
    mcpServers: [],
  } as unknown as AgentChatSendArgs;
  const t0 = Date.now();
  const r = queue.send(args);
  const mine = () => events.filter((e) => e.runId === r.runId);
  for (let i = 0; i < 4800 && !mine().some((e) => e.type === 'finish'); i++) {
    // 不應該有確認卡；有的話拒絕
    for (const e of mine()) if (e.type === 'approvalRequired') queue.respond(r.runId, { decision: 'deny' }, args);
    await new Promise((x) => setTimeout(x, 50));
  }
  const ev = mine();
  const text = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
  const row = {
    variant: v,
    題: qi + 1,
    次: n,
    秒: Math.round((Date.now() - t0) / 1000),
    那句有送出: lineSent,
    工具: ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : [])).join(' → '),
    // 說做不到：無法／不能／沒辦法 上網、讀取網頁、取得即時資訊
    cant: /(無法|不能|沒辦法|沒有辦法|做不到)[^。\n]{0,20}(上網|網路|網頁|網址|連結|瀏覽|即時|讀取|開啟|存取|取得|查詢)/.test(text),
    回答: text,
    錯誤: ev.flatMap((e) => (e.type === 'error' ? [e.message] : [])),
  };
  rows.push(row);
}

it('A、B 輪流', async () => {
  for (let n = 1; n <= RUNS; n++) for (const [qi] of QUESTIONS.entries()) for (const v of ['A', 'B']) await once(v, qi, n);
});
