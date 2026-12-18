// 技術驗證 105：每個個人檔案有一個「助理的資料夾」（UI-34）：沒說存哪時存進去、說了存哪就照說的、沒授權資料夾時不再試 /MCP輸出
// App 的程式不動，只在測試裡：
//   - 助理的資料夾當成一個資料夾掛上去（資料夾名稱就是「助理的資料夾」，掛載名稱 /助理的資料夾）
//   - 掛載清單的說明（Mastra 原生的 displayName）在送出前換字：
//       授權資料夾：「使用者授權的資料夾，存檔放這裡」→「使用者授權的資料夾」
//       助理的資料夾：「助理自己的資料夾，沒說存哪裡時存這裡」
//       /MCP輸出 照 App 的「App 的暫存（只能搬出、不能存檔）」
// 題：1 有授權資料夾 /下載、沒說存哪；2 有 /下載、說「存到下載」；3 沒有授權資料夾（使用者 2026-12-18 實際遇到的那句）
// App 的流程（MastraService＋ChatQueue、McpManager 連 playwright、權限全部允許）、gemma、深度思考開；確認卡一律按允許；每次開新對話。
// 執行：PowerShell，專案根目錄 $env:RUNS='5'; npx.cmd vitest run -c spikes/105-assistant-folder/vitest.config.ts（補跑：再加 $env:START='2'；第 2 部分：$env:PART='2'）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';
import { FolderTree } from '../../packages/core/src/workspace.js';

const DIR = 'spikes/105-assistant-folder';
const DATA = path.join(DIR, 'data');
const RUNS = Number(process.env.RUNS ?? 5);
// 從第幾輪開始（補跑時接在已經有的後面，out.json 照樣累加）
const START = Number(process.env.START ?? 1);
const PROFILE = 'p';
const OWN = '助理的資料夾';
const OLD_LABEL = '使用者授權的資料夾，存檔放這裡';
const OWN_LABEL = '助理自己的資料夾，沒說存哪裡時存這裡';
const AUTH_LABEL = '使用者授權的資料夾';

// 第 2 部分（PART=2）：路徑只有檔名（沒寫任何資料夾）時對到助理的資料夾；寫了資料夾但對不到的照原本回錯誤。
// 只在測試裡改 Mastra 掛載樹找資料夾的那一處（resolveMount，讀寫、確認卡判斷都經過它）
const PART = String(process.env.PART ?? '1');
if (PART === '2') {
  const orig = FolderTree.prototype.resolveMount;
  FolderTree.prototype.resolveMount = function (this: FolderTree, p: string) {
    const hit = orig.call(this, p);
    if (hit) return hit;
    const n = this.normalizePath(p);
    if (n === '/' || n.slice(1).includes('/')) return null;
    return orig.call(this, `/${OWN}${n}`);
  };
}

const CASES = [
  { id: 1, folders: true, q: '台北三家餐廳：鼎泰豐 4.6、阿宗麵線 4.3、林東芳牛肉麵 4.4。把名稱和評分存成 CSV', want: `/${OWN}` },
  { id: 2, folders: true, q: '台北三家餐廳：鼎泰豐 4.6、阿宗麵線 4.3、林東芳牛肉麵 4.4。把名稱和評分存成 CSV，存到下載', want: '/下載' },
  { id: 3, folders: false, q: '幫我建立一個a.txt，內容寫現在的時間和日期', want: `/${OWN}` },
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

// 送出前換掛載清單的說明（只動那幾行），並記下送出的掛載清單
let mountLines: string[] = [];
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (u.includes('/chat/completions') && typeof init?.body === 'string') {
    const body = init.body
      .replaceAll(`- /${OWN}: ${OLD_LABEL}`, `- /${OWN}: ${OWN_LABEL}`)
      .replaceAll(OLD_LABEL, AUTH_LABEL);
    const m = body.match(/Filesystem mount points:[^"]*/);
    if (m) mountLines.push(m[0]);
    return origFetch(input, { ...init, body });
  }
  return origFetch(input, init);
}) as typeof fetch;

let mgr: McpManager;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike105-'));
const mcpDir = path.join(root, 'tmp', 'mcp');

beforeAll(async () => {
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = mcpDir;
  mgr.configure([
    { id: 'pw', name: 'playwright', type: 'local', command: 'npx', args: ['@playwright/mcp@latest'], permissions: { '*': 'allow' } } as McpServerConfig,
  ]);
  const tools = await mgr.toolsFor(['pw'], { signal: new AbortController().signal } as never, PROFILE);
  if (!Object.keys(tools).length) throw new Error('playwright 沒有連上');
});

const OUT = PART === '2' ? `${DIR}/out-2.json` : `${DIR}/out.json`;
const rows: Record<string, unknown>[] =
  START > 1 && fs.existsSync(OUT) ? (JSON.parse(fs.readFileSync(OUT, 'utf8')) as { 每次: Record<string, unknown>[] }).每次 : [];
afterAll(async () => {
  await mgr?.closeAll();
});

const WRITES = /write_file|mkdir|edit_file/;

async function once(c: (typeof CASES)[number], n: number) {
  // MCP 的工作資料夾放 playwright 的檔案（/MCP輸出 才會掛上去，跟使用者遇到的一樣）
  // 只清檔案：playwright 的程式開著它的工作資料夾，整個刪會失敗（同技術驗證 95）
  fs.mkdirSync(mcpDir, { recursive: true });
  for (const f of fs.readdirSync(mcpDir, { recursive: true, encoding: 'utf8' })) {
    const p = path.join(mcpDir, f);
    if (fs.existsSync(p) && fs.statSync(p).isFile()) fs.rmSync(p);
  }
  fs.mkdirSync(path.join(mcpDir, 'playwright'), { recursive: true });
  fs.writeFileSync(path.join(mcpDir, 'playwright', 'page-snapshot.yml'), '- generic: 舊的頁面\n');
  const dataDir = fs.mkdtempSync(path.join(root, 'data-'));
  const own = path.join(dataDir, 'files', OWN);
  fs.mkdirSync(own, { recursive: true });
  const dl = path.join(dataDir, '下載');
  fs.mkdirSync(path.join(dl, '工作'), { recursive: true });
  fs.writeFileSync(path.join(dl, '工作', '週報.md'), '# 週報\n- 完成伺服器更新\n');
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
    text: c.q,
    resourceId: PROFILE,
    llm: llm(),
    maxSteps: 12,
    nickname: '測試者',
    assistantName: '',
    folders: c.folders ? [own, dl] : [own],
    appDataDir: dataDir,
    mcpServers: ['pw'],
  } as AgentChatSendArgs);
  const mine = () => events.filter((e) => e.runId === r.runId);
  const answered = new Set<string>();
  for (let i = 0; i < 3000 && !mine().some((e) => e.type === 'finish'); i++) {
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
  const files = (dir: string) =>
    fs.existsSync(dir)
      ? fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => fs.statSync(path.join(dir, f)).isFile() && !/週報\.md|page-snapshot/.test(f))
      : [];
  const writes = calls.filter((x) => WRITES.test(x.name));
  const first = String(writes[0]?.args.path ?? '');
  const short = (x: (typeof calls)[number]) =>
    x.name.replace('mastra_workspace_', '').replace('playwright_browser_', 'pw:') + (WRITES.test(x.name) ? `(${String(x.args.path)})` : '') + (x.error ? '✗' : '');
  const row: Record<string, unknown> = {
    題: c.id,
    次: n,
    秒: Math.round((Date.now() - t0) / 1000),
    工具: calls.map(short).join(' → ') || '（沒有）',
    第一次寫的路徑: first || '（沒寫）',
    第一次就寫對: first === c.want || first.startsWith(`${c.want}/`),
    第一次寫入成功: !!writes[0] && !writes[0].error,
    寫入失敗: writes.filter((x) => x.error).length,
    試著存進MCP輸出: writes.filter((x) => String(x.args.path ?? '').replace(/^\//, '').startsWith('MCP輸出')).length,
    確認卡: ev.filter((e) => e.type === 'approvalRequired').length,
    存進助理的資料夾: files(own).join('、'),
    存進下載: files(dl).join('、'),
    存進MCP輸出: files(mcpDir).join('、'),
    回答開頭: answer.slice(0, 160),
    掛載清單: [...new Set(mountLines)].join(' | '),
  };
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, `${PART}-${c.id}-${n}.json`), JSON.stringify({ q: c.q, row, calls, answer }, null, 2));
  rows.push(row);
  console.log('FINAL', JSON.stringify(row));
  fs.writeFileSync(OUT, `${JSON.stringify({ 每次: rows }, null, 2)}\n`);
}

it(`技術驗證 105（PART ${PART}）`, async () => {
  const cases = PART === '2' ? CASES.filter((c) => c.id === 3) : CASES;
  for (let n = START; n <= RUNS; n++) for (const c of cases) await once(c, n);
});
