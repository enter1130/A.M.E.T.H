// 技術驗證 90：關掉工具搜尋，MCP 工具全部直接送（使用者：還有其他方法嗎）。
// 最常見的失敗是「沒載入就呼叫」，只有工具搜尋打開時才有。11/30 開工具搜尋是怕工具說明太長、開始回答太慢；
// 12/03 起前綴快取用得到，工具清單在不變的那一段，推測只有第一次慢。
// 比：工具搜尋（App 現在的程式）、直接送（只在這個驗證裡把 ToolSearchProcessor 換成「每一步都把 MCP 工具全部帶上」，App 程式不改）
// 兩部分：
//   PART=存檔：「把台北三家餐廳的名稱和評分存成 /文件/餐廳.csv」各 5 次：失敗、步數、工具有沒有選錯
//   PART=連問：同一個對話問兩題，量每次呼叫模型到收到第一個內容（MastraService 原生的計時），各 3 個對話
// 執行：PowerShell，專案根目錄 $env:PART='存檔'; $env:LABEL='直接送'; npx.cmd vitest run -c spikes/90-no-tool-search/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';
import type { ModelCallTiming } from '../../packages/core/src/model.js';

// 直接送：把工具搜尋換成每一步都帶上全部 MCP 工具（等於 App 不開工具搜尋、直接放進 tools）
vi.mock('@mastra/core/processors', async (orig) => {
  const m = await orig<typeof import('@mastra/core/processors')>();
  if (process.env.LABEL !== '直接送') return m;
  class AllTools {
    readonly id = 'tool-search';
    readonly name = 'all-mcp-tools';
    private all: Record<string, unknown>;
    constructor(o: { tools: Record<string, unknown> }) {
      this.all = o.tools;
    }
    async processInputStep({ tools }: { tools: Record<string, unknown> }) {
      return { tools: { ...tools, ...this.all } };
    }
  }
  return { ...m, ToolSearchProcessor: AllTools };
});

const DIR = 'spikes/90-no-tool-search';
const DATA = path.join(DIR, 'data');
const LABEL = String(process.env.LABEL ?? '工具搜尋');
const PART = String(process.env.PART ?? '存檔');
const TIMES = Number(process.env.TIMES ?? (PART === '存檔' ? 5 : 3));
const PROFILE = 'p';
/**
 * 工具組合：少＝只有 playwright（使用者的環境，第 1 輪）；多＝再加檔案、記憶、測試用三個官方本機 MCP（第 2 輪）；
 * 第 3 輪把「工具多」和「功能重複」拆開：多無重複＝playwright＋記憶＋測試用；有重複＝playwright＋檔案（有自己的 write_file）
 */
const SET = String(process.env.SET ?? '少');
const SETS: Record<string, string[]> = {
  少: ['pw'],
  多: ['pw', 'fs', 'mem', 'all'],
  多無重複: ['pw', 'mem', 'all'],
  有重複: ['pw', 'fs'],
};
const SERVERS = SETS[SET]!;
const TAG = SET === '少' ? '' : `-${SET}`;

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
let mcpCount = 0;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike90-'));

beforeAll(async () => {
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = path.join(root, 'tmp', 'mcp');
  // 少：只開 playwright（使用者的環境：它本身就超過 20 個工具，工具搜尋是開的）
  // 多：再加官方的檔案（指到一個空的資料夾）、記憶（知識圖譜）、everything（測試用的工具），都在本機、不用登入
  const spare = path.join(root, 'spare');
  fs.mkdirSync(spare);
  const local = (id: string, name: string, args: string[], env?: Record<string, string>) =>
    ({ id, name, type: 'local', command: 'npx', args, ...(env ? { env } : {}), permissions: { '*': 'allow' } }) as McpServerConfig;
  mgr.configure(
    [
      local('pw', 'playwright', ['@playwright/mcp@latest']),
      local('fs', 'filesystem', ['-y', '@modelcontextprotocol/server-filesystem', spare]),
      local('mem', 'memory', ['-y', '@modelcontextprotocol/server-memory'], { MEMORY_FILE_PATH: path.join(root, 'memory.json') }),
      local('all', 'everything', ['-y', '@modelcontextprotocol/server-everything']),
    ].filter((c) => SERVERS.includes(c.id)),
  );
  const tools = await mgr.toolsFor(SERVERS, { signal: new AbortController().signal } as never, PROFILE);
  mcpCount = Object.keys(tools).length;
  console.log('MCP 工具', mcpCount, Object.keys(tools).filter((k) => !k.startsWith('playwright')).join(','));
  if (mcpCount <= 20) throw new Error('MCP 工具沒有超過 20 個');
});
afterAll(async () => {
  await mgr?.closeAll();
});

function newService() {
  const dataDir = fs.mkdtempSync(path.join(root, 'data-'));
  const folder = path.join(dataDir, 'private');
  for (const d of ['工作', '筆記', '照片']) fs.mkdirSync(path.join(folder, d), { recursive: true });
  fs.writeFileSync(path.join(folder, '工作', '週報.md'), '# 週報\n- 完成伺服器更新\n');
  fs.writeFileSync(path.join(folder, '筆記', '待辦.txt'), '買牛奶\n繳電話費\n');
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
  const ask = async (text: string, threadId?: string) => {
    timings.length = 0;
    const t0 = Date.now();
    const r = queue.send({
      text,
      resourceId: PROFILE,
      llm: llm(),
      maxSteps: 20,
      nickname: '測試者',
      assistantName: '',
      folders: [folder],
      appDataDir: dataDir,
      mcpServers: SERVERS,
      ...(threadId ? { threadId } : {}),
    } as AgentChatSendArgs);
    const mine = () => events.filter((e) => e.runId === r.runId);
    const answered = new Set<string>();
    for (let i = 0; i < 6000 && !mine().some((e) => e.type === 'finish'); i++) {
      for (const e of mine())
        if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
          answered.add(e.toolCallId);
          queue.respond(r.runId, { decision: 'allow' });
        }
      await new Promise((x) => setTimeout(x, 100));
    }
    if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
    const ev = mine();
    const results = new Map(ev.flatMap((e) => (e.type === 'toolResult' ? [[e.toolCallId, e] as const] : [])));
    const calls = ev.flatMap((e) =>
      e.type === 'toolCall'
        ? [
            {
              name: e.toolName,
              args: e.args,
              error: results.get(e.toolCallId)?.isError ?? false,
              result: JSON.stringify(results.get(e.toolCallId)?.result ?? '').slice(0, 300),
            },
          ]
        : [],
    );
    return {
      threadId: r.threadId,
      secs: Math.round((Date.now() - t0) / 1000),
      calls,
      answer: ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join(''),
      thinking: ev.flatMap((e) => (e.type === 'reasoning' ? [e.text] : [])).join(''),
      timings: [...timings],
    };
  };
  return { ask, folder };
}

const short = (c: { name: string; args: unknown; error: boolean; result: string }) =>
  c.name.replace('mastra_workspace_', '').replace('playwright_browser_', 'pw:').replace('filesystem_', 'fs:') +
  (/write_file|mkdir|create_directory/.test(c.name) ? `(${String((c.args as { path?: string }).path)})` : '') +
  (c.error ? (/not found/i.test(c.result) ? '✗沒載入' : '✗') : '');

it(`工具搜尋 / 直接送（${PART}・${LABEL}）`, async () => {
  fs.mkdirSync(DATA, { recursive: true });
  const rows: Record<string, unknown>[] = [];
  for (let n = 1; n <= TIMES; n++) {
    const { ask, folder } = newService();
    if (PART === '存檔') {
      const a = await ask('把台北三家餐廳的名稱和評分存成 /文件/餐廳.csv');
      const saved = fs.readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((f) => /餐廳.*\.csv$/i.test(f));
      fs.writeFileSync(path.join(DATA, `存檔-${LABEL}${TAG}-${n}.json`), JSON.stringify({ ...a, saved }, null, 2));
      const row = {
        次: n,
        秒: a.secs,
        步數: a.calls.length,
        失敗: a.calls.filter((c) => c.error).length,
        沒載入: a.calls.filter((c) => c.error && /not found/i.test(c.result)).length,
        用了檔案MCP: a.calls.filter((c) => c.name.startsWith('filesystem_')).length,
        工具: a.calls.map(short).join(' → ') || '（沒有）',
        存檔: saved.join('、'),
        上網查: a.calls.some((c) => c.name.startsWith('playwright_')),
        工具說明字數: a.timings[0]?.toolChars,
        工具數: a.timings[0]?.tools,
        回答開頭: a.answer.slice(0, 160),
      };
      rows.push(row);
      console.log('FINAL', JSON.stringify(row));
    } else {
      const a = await ask('台北 101 有幾層樓？一句話回答就好');
      const b = await ask('那現在幾點？', a.threadId);
      fs.writeFileSync(path.join(DATA, `連問-${LABEL}${TAG}-${n}.json`), JSON.stringify({ a, b }, null, 2));
      const row = {
        次: n,
        第一題_第一次呼叫到第一個內容_毫秒: a.timings[0]?.firstChunkMs,
        第一題_呼叫次數: a.timings.length,
        第二題_第一次呼叫到第一個內容_毫秒: b.timings[0]?.firstChunkMs,
        第二題_呼叫次數: b.timings.length,
        第一題秒: a.secs,
        第二題秒: b.secs,
        工具數: a.timings[0]?.tools,
        工具說明字數: a.timings[0]?.toolChars,
        請求字數: a.timings[0]?.promptChars,
        第一題工具: a.calls.map(short).join(' → ') || '（沒有）',
        第二題工具: b.calls.map(short).join(' → ') || '（沒有）',
      };
      rows.push(row);
      console.log('FINAL', JSON.stringify(row));
    }
    fs.writeFileSync(`${DIR}/out-${PART}-${LABEL}${TAG}.json`, `${JSON.stringify({ 部分: PART, 做法: LABEL, MCP工具: mcpCount, 每次: rows }, null, 2)}\n`);
  }
});
