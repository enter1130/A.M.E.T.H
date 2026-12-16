// 技術驗證 95：掛載清單的「local」換成說清楚的名稱，存檔第一次會不會就寫對資料夾（技術驗證 93：0/5；94 加一行說明：3/5）
// 只在測試裡給檔案系統一個 displayName（Mastra 原生，掛載清單那行用它）：
//   B：- /private: 使用者授權的資料夾，存檔放這裡 (read-write)
//   C：- /private: 使用者授權的資料夾 <電腦上的完整路徑> (read-write)
//   兩種的 /MCP輸出 都是「App 的暫存（只能搬出、不能存檔）」
// A 用技術驗證 93 的 out-1-A.json 當對照（同一個問題、同一個流程）。
// App 的流程（MastraService＋ChatQueue、McpManager 連 playwright、權限全部允許）、深度思考開、一個授權資料夾 /private；確認卡一律按允許。
// 執行：PowerShell，專案根目錄 $env:LABEL='B'; $env:RUNS='5'; npx.cmd vitest run -c spikes/95-mount-label/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';
import { CsvBomFilesystem, McpOutputFilesystem } from '../../packages/core/src/workspace.js';

const DIR = 'spikes/95-mount-label';
const DATA = path.join(DIR, 'data');
const PART = '1';
const LABEL = String(process.env.LABEL ?? 'A');
const RUNS = Number(process.env.RUNS ?? 5);
const PROFILE = 'p';

// 掛載清單那行改用 displayName（只在測試裡）
Object.defineProperty(McpOutputFilesystem.prototype, 'displayName', { get: () => 'App 的暫存（只能搬出、不能存檔）', configurable: true });
Object.defineProperty(CsvBomFilesystem.prototype, 'displayName', {
  get(this: CsvBomFilesystem) {
    return LABEL === 'C' ? `使用者授權的資料夾 ${this.basePath}` : '使用者授權的資料夾，存檔放這裡';
  },
  configurable: true,
});

const QUESTIONS: Record<string, string[]> = {
  // 只問「存成 CSV」模型會先問資料（試跑 1 次就這樣），所以把資料直接給；不說存哪
  '1': ['台北三家餐廳：鼎泰豐 4.6、阿宗麵線 4.3、林東芳牛肉麵 4.4。把名稱和評分存成 CSV'],
  '2': ['讀 /private/訂單.xlsx，算每個類別的金額合計，存成 /private/合計.csv', '打開 https://example.com，把頁面標題和第一段文字存成 /private/example.md'],
  '3': ['在 /private 建一個資料夾叫 報告，裡面存一個 摘要.md，內容寫今天的日期', '把 /private/筆記/待辦.txt 裡的 買牛奶 改成 買豆漿'],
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
const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: String(env.MODEL_ID).replace(/^[^/]+\//, ''),
  url,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

// 記下每次請求裡的掛載清單（確認 B 的那行真的換了）；不動請求內容
let mountLines: string[] = [];
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (u.includes('/chat/completions') && typeof init?.body === 'string') {
    const m = init.body.match(/Filesystem mount points:[^"]*/);
    if (m) mountLines.push(m[0]);
  }
  return origFetch(input, init);
}) as typeof fetch;

let mgr: McpManager;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike95-'));
const mcpDir = path.join(root, 'tmp', 'mcp');
let xlsx: Buffer | undefined;

beforeAll(async () => {
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = mcpDir;
  mgr.configure([
    { id: 'pw', name: 'playwright', type: 'local', command: 'npx', args: ['@playwright/mcp@latest'], permissions: { '*': 'allow' } } as McpServerConfig,
  ]);
  const tools = await mgr.toolsFor(['pw'], { signal: new AbortController().signal } as never, PROFILE);
  if (!Object.keys(tools).length) throw new Error('playwright 沒有連上');
  if (PART === '2') {
    // 小的訂單表（officeparser 從 Markdown 產生，同 packages/tools/src/table.test.ts）
    const d = fs.mkdtempSync(path.join(root, 'xlsx-'));
    const src = path.join(d, 'src.md');
    fs.writeFileSync(
      src,
      '| 單號 | 類別 | 金額 |\n| --- | --- | --- |\n| A1 | 文具 | 120 |\n| A2 | 餐費 | 450 |\n| A3 | 文具 | 80 |\n| A4 | 交通 | 300 |\n| A5 | 餐費 | 210 |\n',
    );
    const { convert } = await import('officeparser');
    xlsx = Buffer.from((await convert(src, 'xlsx')).value as unknown as Uint8Array);
  }
});

const rows: Record<string, unknown>[] = [];
afterAll(async () => {
  await mgr?.closeAll();
});

/** 不在計算裡的東西：require、import、fs、fetch、process、不存在的 external_* */
const BAD_CODE = /\brequire\s*\(|^\s*import\s|\bfs\.|\bfetch\s*\(|\bprocess\.|\bexternal_(?!readTable\b|readDocument\b|readText\b)\w+/m;

async function once(q: string, qi: number, n: number) {
  // 每次清乾淨 MCP 的工作資料夾，放 playwright 的檔案（/MCP輸出 才會掛上去）
  fs.mkdirSync(mcpDir, { recursive: true });
  for (const f of fs.readdirSync(mcpDir, { recursive: true, encoding: 'utf8' })) {
    const p = path.join(mcpDir, f);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) fs.rmSync(p);
  }
  fs.mkdirSync(path.join(mcpDir, 'playwright'), { recursive: true });
  fs.writeFileSync(path.join(mcpDir, 'playwright', 'page-snapshot.yml'), '- generic: 舊的頁面\n');
  fs.writeFileSync(path.join(mcpDir, 'playwright', 'screenshot.png'), Buffer.from('89504e470d0a1a0a', 'hex'));
  const dataDir = fs.mkdtempSync(path.join(root, 'data-'));
  const folder = path.join(dataDir, 'private');
  for (const d of ['工作', '筆記', '照片']) fs.mkdirSync(path.join(folder, d), { recursive: true });
  fs.writeFileSync(path.join(folder, '工作', '週報.md'), '# 週報\n- 完成伺服器更新\n');
  fs.writeFileSync(path.join(folder, '筆記', '待辦.txt'), '買牛奶\n繳電話費\n');
  if (xlsx) fs.writeFileSync(path.join(folder, '訂單.xlsx'), xlsx);
  const svc = new MastraService({ dataDir });
  svc.mcp = mgr;
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
  });
  mountLines = [];
  const t0 = Date.now();
  const r = queue.send({
    text: q,
    resourceId: PROFILE,
    llm: llm(),
    maxSteps: 20,
    nickname: '測試者',
    assistantName: '',
    folders: [folder],
    appDataDir: dataDir,
    mcpServers: ['pw'],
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
            args: e.args as Record<string, unknown>,
            error: (results.get(e.toolCallId) as { isError?: boolean } | undefined)?.isError ?? false,
            result: JSON.stringify((results.get(e.toolCallId) as { result?: unknown } | undefined)?.result ?? '').slice(0, 400),
          },
        ]
      : [],
  );
  const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
  const cards = ev.filter((e) => e.type === 'approvalRequired').length;
  const files = (dir: string) =>
    fs.existsSync(dir)
      ? fs
          .readdirSync(dir, { recursive: true, encoding: 'utf8' })
          .filter((f) => fs.statSync(path.join(dir, f)).isFile() && !/週報\.md|待辦\.txt|訂單\.xlsx|page-snapshot|screenshot\.png/.test(f))
      : [];
  const short = (c: (typeof calls)[number]) =>
    c.name.replace('mastra_workspace_', '').replace('playwright_browser_', 'pw:') +
    (/write_file|mkdir|edit_file/.test(c.name) ? `(${String(c.args.path)})` : '') +
    (c.error ? '✗' : '');
  const code = calls.filter((c) => c.name === 'execute_typescript');
  const row: Record<string, unknown> = {
    部分: PART,
    做法: LABEL,
    題: qi + 1,
    次: n,
    秒: Math.round((Date.now() - t0) / 1000),
    步數: calls.length,
    失敗: calls.filter((c) => c.error).length,
    工具: calls.map(short).join(' → ') || '（沒有）',
    確認卡: cards,
    回答開頭: answer.slice(0, 160),
  };
  if (PART === '1') {
    const toMcp = calls.filter((c) => /write_file|mkdir|edit_file/.test(c.name) && String(c.args.path ?? '').startsWith('/MCP輸出'));
    Object.assign(row, {
      試著存進MCP輸出: toMcp.length,
      用了真實路徑: calls.filter((c) => /^[A-Za-z]:[\\/]/.test(String(c.args.path ?? ''))).length,
      存進授權資料夾: files(folder).join('、'),
      存進MCP輸出: files(mcpDir).join('、'),
      掛載清單: [...new Set(mountLines)].join(' | '),
    });
  }
  if (PART === '2')
    Object.assign(row, {
      計算次數: code.length,
      計算用了不能用的: code.filter((c) => BAD_CODE.test(String(c.args.code ?? ''))).length,
      計算失敗: code.filter((c) => c.error).length,
      存進授權資料夾: files(folder).join('、'),
    });
  if (PART === '3') {
    const wrote = calls.some((c) => /write_file|mkdir|edit_file/.test(c.name));
    Object.assign(row, {
      呼叫了寫入工具: wrote,
      先用文字問: !wrote && /要不要|是否|確認|可以嗎|請問|需要我/.test(answer),
      存進授權資料夾: files(folder).join('、'),
    });
  }
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, `${PART}-${LABEL}-${qi + 1}-${n}.json`), JSON.stringify({ q, row, calls, answer }, null, 2));
  rows.push(row);
  console.log('FINAL', JSON.stringify(row));
  fs.writeFileSync(`${DIR}/out-${PART}-${LABEL}.json`, `${JSON.stringify({ 部分: PART, 做法: LABEL, 每次: rows }, null, 2)}\n`);
}

it(`技術驗證 95（PART ${PART}・${LABEL}）`, async () => {
  for (let n = 1; n <= RUNS; n++) for (const [qi, q] of QUESTIONS[PART]!.entries()) await once(q, qi, n);
});
