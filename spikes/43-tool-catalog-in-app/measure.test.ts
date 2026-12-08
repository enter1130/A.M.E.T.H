// 技術驗證 43：用 App 本身的流程重量「工具搜尋時 gemma 先直接呼叫還沒載入的工具」
// 起因：技術驗證 42（自己組的 Agent）加那一句 0/5，App 裡實際試第一次還是失敗（使用者截圖，2026-12-08）
// 跟 App 一樣：MastraService（Workspace、內建工具、現在時間、記憶）＋真的 McpManager；
//   伺服器照使用者現在開的：playwright（npx @playwright/mcp@latest，真的工具和說明）＋ HR（技術驗證 40 的假伺服器，自動登入）
//   深度思考、看圖片打開；授權資料夾用暫存資料夾；不碰使用者的資料
// 第 1 輪（out-line*.json）：A 沒有那一句（轉送站拿掉）、C 有那一句「清單上的工具要先用 load_tool 載入才能呼叫。」
// 第 2 輪（2026-12-08，那一句已撤掉；out.json）：A 現在的程式、B Mastra 原生的 search.autoLoad（測試裡包一層 ToolSearchProcessor 打開，App 程式不改）
//   各 5 次，問題「查 HR 的薪資」，每次新對話（out-autoload*.json）
// 第 3 輪（out-nocatalog*.json）：D 關掉清單（injectCatalog: false，其他照 App 的），兩個問題「查 HR 的薪資」「你有哪些工具可以用？」；
//   A（現在的程式）只問第二個當對照（第一個在第 2 輪量過）。各 5 次，每次新對話；轉送站把每組第一個請求存下來
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/43-tool-catalog-in-app/vitest.config.ts
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

// B：App 建 ToolSearchProcessor 時多打開 autoLoad；D：關掉清單（其他設定照 App 的）
const flags = vi.hoisted(() => ({ autoLoad: false, noCatalog: false }));
vi.mock('@mastra/core/processors', async (orig) => {
  const m = (await orig()) as typeof import('@mastra/core/processors');
  class ToolSearchProcessor extends m.ToolSearchProcessor {
    constructor(o: ConstructorParameters<typeof m.ToolSearchProcessor>[0]) {
      super({
        ...o,
        ...(flags.autoLoad ? { search: { ...o.search, autoLoad: true } } : {}),
        ...(flags.noCatalog ? { injectCatalog: false } : {}),
      });
    }
  }
  return { ...m, ToolSearchProcessor };
});
import { McpManager } from '../../packages/core/src/mcp.js';
import { startFakeStepUp, type FakeStepUp } from '../40-mcp-step-up/fake-step-up.js';

const DIR = 'spikes/43-tool-catalog-in-app';
const RUNS = 5;
const QUESTIONS = { salary: '查 HR 的薪資', list: '你有哪些工具可以用？' } as const;
type Q = keyof typeof QUESTIONS;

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
let upstream = String(env.MODEL_URL ?? '').replace(/\/+$/, '');
if (!/\/v1$/.test(upstream)) upstream += '/v1';
const MODEL = String(env.MODEL_ID).replace(/^[^/]+\//, '');

// ---- 轉送站：記下每種做法第一個請求 ----
let saveNext: string | null = null;
let proxy: http.Server;
let proxyUrl = '';
function startProxy() {
  proxy = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'POST' && body) {
      const j = JSON.parse(body) as { messages?: { role: string; content: unknown }[]; stream?: boolean };
      if (saveNext && j.stream) {
        fs.writeFileSync(saveNext, JSON.stringify(j, null, 2));
        saveNext = null;
      }
      body = JSON.stringify(j);
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers))
      if (typeof v === 'string' && !['host', 'content-length', 'connection'].includes(k)) headers[k] = v;
    const r = await fetch(upstream + String(req.url).replace(/^\/v1/, ''), {
      method: req.method,
      headers,
      ...(req.method === 'POST' ? { body } : {}),
    });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    if (r.body) for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) res.write(c);
    res.end();
  });
  return new Promise<void>((ok) =>
    proxy.listen(0, '127.0.0.1', () => {
      proxyUrl = `http://127.0.0.1:${(proxy.address() as { port: number }).port}/v1`;
      ok();
    }),
  );
}

let fake: FakeStepUp;
let mgr: McpManager;
let svc: MastraService;
let dataDir: string;
let folder: string;
const PROFILE = 'work';

beforeAll(async () => {
  await startProxy();
  fake = await startFakeStepUp({ secretLifeMs: 3_600_000 });
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike43-'));
  folder = path.join(dataDir, '文件');
  fs.mkdirSync(folder);
  mgr = new McpManager(() => {}, { save: async () => {}, open: (u) => fake.browse(u) });
  mgr.workDir = path.join(dataDir, 'tmp', 'mcp');
  const servers: McpServerConfig[] = [
    { id: 'pw', name: 'playwright', type: 'local', command: 'npx', args: ['@playwright/mcp@latest'], permissions: { '*': 'allow' } },
    { id: 'hr', name: 'HR', type: 'url', url: fake.secretUrl, permissions: { '*': 'allow' }, oauth: { clientId: fake.clientId, profiles: { [PROFILE]: {} } } },
  ];
  mgr.configure(servers);
  for (let t = 0; t < 120_000; t += 200) {
    await new Promise((r) => setTimeout(r, 200));
    if (Object.keys(mgr.toolsFor(['pw'], { signal: new AbortController().signal } as never, PROFILE)).length) break;
  }
  await mgr.login('hr', PROFILE);
  for (let t = 0; t < 30_000; t += 200) {
    await new Promise((r) => setTimeout(r, 200));
    if (Object.keys(mgr.toolsFor(['hr'], { signal: new AbortController().signal } as never, PROFILE)).length) break;
  }
  svc = new MastraService({ dataDir });
  svc.mcp = mgr;
}, 180_000);
afterAll(async () => {
  await mgr?.closeAll();
  await fake?.close();
  proxy?.close();
});

const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: MODEL,
  url: proxyUrl,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const sum = (v: string, q: Q) => {
    const r = rows.filter((x) => x.variant === v && x.q === q);
    return {
      先直接呼叫MCP工具: `${r.filter((x) => x.directFirst).length}/${r.length}`,
      有失敗的步驟: `${r.filter((x) => x.anyFailed).length}/${r.length}`,
      查到薪資: `${r.filter((x) => x.gotSalary).length}/${r.length}`,
      有搜尋或載入: `${r.filter((x) => x.searched).length}/${r.length}`,
      回答提到HR或playwright: `${r.filter((x) => x.mentions).length}/${r.length}`,
      平均秒數: +(r.reduce((a, x) => a + Number(x.sec), 0) / Math.max(1, r.length)).toFixed(1),
    };
  };
  fs.writeFileSync(
    `${DIR}/out-nocatalog.json`,
    JSON.stringify({ 摘要: { 'D 查薪資': sum('D', 'salary'), 'D 有哪些工具': sum('D', 'list'), 'A 有哪些工具': sum('A', 'list') }, 每次: rows }, null, 2),
  );
});

async function once(variant: 'A' | 'D', q: Q, n: number) {
  flags.noCatalog = variant === 'D';
  saveNext = n === 1 ? `${DIR}/out-nocatalog-request-${variant}-${q}.json` : null;
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const t0 = Date.now();
  const r = queue.send({
    text: QUESTIONS[q],
    resourceId: PROFILE,
    llm: llm(),
    maxSteps: 20,
    nickname: '測試者',
    assistantName: '',
    folders: [folder],
    appDataDir: dataDir,
    mcpServers: ['pw', 'hr'],
  } as AgentChatSendArgs);
  for (let i = 0; i < 2400 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++)
    await new Promise((x) => setTimeout(x, 50));
  const mine = events.filter((e) => e.runId === r.runId);
  const calls = mine.flatMap((e) => (e.type === 'toolCall' ? [{ id: e.toolCallId, name: e.toolName }] : []));
  const failed = new Set(mine.flatMap((e) => (e.type === 'toolResult' && e.isError ? [e.toolCallId] : [])));
  const mcpName = (s: string) => s.startsWith('hr_') || s.startsWith('playwright_');
  let text = '';
  for (const e of mine) if (e.type === 'text') text += e.text;
  const row = {
    variant,
    q,
    n,
    順序: calls.map((c) => c.name + (failed.has(c.id) ? '✗' : '')).join(' → ') || '（沒有）',
    directFirst: !!calls[0] && mcpName(calls[0].name),
    gotSalary: calls.some((c) => c.name === 'hr_salary' && !failed.has(c.id)),
    anyFailed: failed.size > 0,
    searched: calls.some((c) => c.name === 'search_tools' || c.name === 'load_tool'),
    mentions: /HR|薪資|playwright|瀏覽器|網頁/i.test(text),
    回答: text.trim().slice(0, 160),
    sec: ((Date.now() - t0) / 1000).toFixed(1),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}

describe('技術驗證 43', () => {
  it('工具都在', () => {
    const names = Object.keys(mgr.toolsFor(['pw', 'hr'], { signal: new AbortController().signal } as never, PROFILE));
    console.log('MCP 工具', names.length, names.filter((x) => x.startsWith('hr_')));
    if (!names.includes('hr_salary') || names.length <= 20) throw new Error('工具不齊：' + names.join(','));
  });
  for (const [v, q] of [['D', 'salary'], ['D', 'list'], ['A', 'list']] as const)
    it(`做法 ${v}：${QUESTIONS[q]}`, { timeout: 900_000 }, async () => {
      for (let i = 1; i <= RUNS; i++) await once(v, q, i);
    });
});
