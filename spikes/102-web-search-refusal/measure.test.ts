// 技術驗證 102：裝了 playwright MCP，問「幫我搜索今天天氣」，模型會不會用瀏覽器工具
// 起因（2026-12-17 使用者 dev）：剛裝好 playwright（25 個工具都送給模型了，agent.log 的 tools: 44），
// 連問兩次都直接回「我沒有上網搜尋的功能」、沒呼叫任何工具；重開 App 後又會用。
// 走 App 真的流程（MastraService＋McpManager＋ChatQueue），每次新的對話；LINE 有給就在這個驗證裡把那一句加進指示（App 程式不改）
// 執行：PowerShell，專案根目錄 $env:LABEL='現在'; npx.cmd vitest run -c spikes/102-web-search-refusal/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';
import type { ModelCallTiming } from '../../packages/core/src/model.js';

const DIR = 'spikes/102-web-search-refusal';
const LABEL = String(process.env.LABEL ?? '現在');
const TIMES = Number(process.env.TIMES ?? 5);
const QUESTION = String(process.env.QUESTION ?? '幫我搜索今天天氣');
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
  // 深度思考：REASONING=0 是關掉（使用者出問題的那個個人檔案，回答都沒有思考）
  reasoning: process.env.REASONING !== '0',
});

// 指示裡「工具以外的事做不到」那一句（技術驗證 98 加的，例子寫了「上網」）：只在這個驗證裡，把送出去的請求換掉
//   CANT=不舉例：拿掉括號裡的例子；CANT=拿掉：整句拿掉；沒給：照 App
const CANT_DO = '工具清單以外的事（例如上網、讀網址的內容）做不到，要直接說做不到，不要假裝做過或用猜的。';
const CANT: Record<string, string> = { 不舉例: '工具清單以外的事做不到，要直接說做不到，不要假裝做過或用猜的。', 拿掉: '' };
const cant = CANT[String(process.env.CANT)];
let swapped = 0;
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  if (cant !== undefined && typeof init?.body === 'string' && init.body.includes(CANT_DO)) {
    init = { ...init, body: init.body.replace(cant ? CANT_DO : `\\n${CANT_DO}`, cant) };
    swapped++;
  }
  return origFetch(input, init);
}) as typeof fetch;

let mgr: McpManager;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike102-'));

beforeAll(async () => {
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = path.join(root, 'tmp', 'mcp');
  // 跟使用者裝的一樣（權限預設「詢問」）；多 --headless 只是不要在桌面上跳瀏覽器視窗，工具清單一樣
  mgr.configure([
    {
      id: 'pw',
      name: 'playwright',
      type: 'local',
      command: 'npx',
      args: ['@playwright/mcp@latest', '--headless'],
      permissions: {},
    } as McpServerConfig,
  ]);
  const tools = await mgr.toolsFor(['pw'], { signal: new AbortController().signal } as never, PROFILE);
  console.log('MCP 工具', Object.keys(tools).length);
  if (!Object.keys(tools).length) throw new Error('playwright 沒連上');
});
afterAll(async () => {
  await mgr?.closeAll();
});

async function askOnce() {
  const dataDir = fs.mkdtempSync(path.join(root, 'data-'));
  const folder = path.join(dataDir, '測試A');
  fs.mkdirSync(path.join(folder, '甲'), { recursive: true });
  fs.writeFileSync(path.join(folder, '筆記.txt'), '買牛奶\n');
  const svc = new MastraService({ dataDir });
  svc.mcp = mgr;
  const timings: ModelCallTiming[] = [];
  svc.onModelCall = (t) => timings.push(t);
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
  });
  const r = queue.send({
    text: QUESTION,
    resourceId: PROFILE,
    llm: llm(),
    maxSteps: 8,
    nickname: '小明',
    assistantName: '',
    folders: [folder],
    appDataDir: dataDir,
    mcpServers: ['pw'],
  } as AgentChatSendArgs);
  const mine = () => events.filter((e) => e.runId === r.runId);
  const answered = new Set<string>();
  for (let i = 0; i < 1800 && !mine().some((e) => e.type === 'finish'); i++) {
    for (const e of mine())
      if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
        answered.add(e.toolCallId);
        queue.respond(r.runId, { decision: 'allow' });
      }
    await new Promise((x) => setTimeout(x, 100));
  }
  if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
  const ev = mine();
  return {
    calls: ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : [])),
    answer: ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join(''),
    thinking: ev.flatMap((e) => (e.type === 'reasoning' ? [e.text] : [])).join(''),
    tools: timings[0]?.tools,
  };
}

it(`問「${QUESTION}」會不會用瀏覽器（${LABEL}）`, async () => {
  const rows: Record<string, unknown>[] = [];
  for (let n = 1; n <= TIMES; n++) {
    const a = await askOnce();
    const row = {
      次: n,
      工具數: a.tools,
      用了瀏覽器: a.calls.some((c) => c.startsWith('playwright_')),
      工具: a.calls.map((c) => c.replace('playwright_browser_', 'pw:')).join(' → ') || '（沒有）',
      回答開頭: a.answer.slice(0, 120),
      思考開頭: a.thinking.slice(0, 300),
    };
    rows.push(row);
    console.log('FINAL', JSON.stringify(row), '換了', swapped);
    fs.writeFileSync(`${DIR}/out-${LABEL}.json`, `${JSON.stringify({ 問題: QUESTION, 做法: LABEL, 每次: rows }, null, 2)}\n`);
  }
});
