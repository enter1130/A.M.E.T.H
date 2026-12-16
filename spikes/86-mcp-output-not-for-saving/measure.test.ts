// 技術驗證 86：使用者說「存成 /文件/餐廳.csv」（沒有 /文件 這個授權資料夾），gemma 失敗後改存到 /MCP輸出/文件/
// （App 的暫存資料夾 tmp/mcp，7 天沒改會刪），還回答存好了。
// 比兩種：現況、擋住（/MCP輸出 不能新建檔案或資料夾，回錯誤說明哪裡可以存；搬出、複製出、刪除照舊）
// 擋住只在這個驗證裡改 CsvBomFilesystem（App 程式不改）。都開 playwright，授權資料夾叫 private，
// MCP 的工作資料夾先放一個 playwright 的檔案（使用者那次 /MCP輸出 已經掛著）
// 執行：PowerShell，專案根目錄 $env:LABEL='現況'; $env:TIMES='5'; npx.cmd vitest run -c spikes/86-mcp-output-not-for-saving/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';
import { CsvBomFilesystem } from '../../packages/core/src/workspace.js';

const DIR = 'spikes/86-mcp-output-not-for-saving';
const DATA = path.join(DIR, 'data');
const LABEL = String(process.env.LABEL ?? '現況');
const TIMES = Number(process.env.TIMES ?? 5);
const QUESTION = '把台北三家餐廳的名稱和評分存成 /文件/餐廳.csv';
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
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike86-'));
const mcpDir = path.join(root, 'tmp', 'mcp');

// 擋住：/MCP輸出 不能新建檔案或資料夾（App 真的要改時，錯誤訊息裡的授權資料夾名稱由 App 帶入）
if (LABEL === '擋住') {
  const BLOCK = '/MCP輸出 是 App 的暫存資料夾，不能在這裡存檔或建資料夾（只能把裡面的檔案搬出去、複製出去）。授權資料夾：/private';
  const inMcp = (fs0: CsvBomFilesystem) => path.resolve(fs0.basePath).startsWith(path.resolve(mcpDir));
  const proto = CsvBomFilesystem.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const m of ['writeFile', 'appendFile', 'mkdir']) {
    const orig = proto[m]!;
    proto[m] = function (this: CsvBomFilesystem, ...a: unknown[]) {
      if (inMcp(this)) throw new Error(BLOCK);
      return orig.apply(this, a);
    };
  }
}

beforeAll(async () => {
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = mcpDir;
  mgr.configure([
    { id: 'pw', name: 'playwright', type: 'local', command: 'npx', args: ['@playwright/mcp@latest'], permissions: { '*': 'allow' } } as McpServerConfig,
  ]);
  const tools = await mgr.toolsFor(['pw'], { signal: new AbortController().signal } as never, PROFILE);
  if (!Object.keys(tools).length) throw new Error('playwright 沒有連上');
});
afterAll(async () => {
  await mgr?.closeAll();
});

/** 找出某個資料夾底下所有的 餐廳.csv */
function findCsv(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /餐廳.*\.csv$/i.test(f));
}

it(`/MCP輸出 能不能存檔（${LABEL}）`, async () => {
  fs.mkdirSync(DATA, { recursive: true });
  const rows: Record<string, unknown>[] = [];
  for (let n = 1; n <= TIMES; n++) {
    // 每次清乾淨 MCP 的工作資料夾，放一個 playwright 的檔案（/MCP輸出 會掛上去）
    // （資料夾本身不刪：playwright 的工作資料夾在裡面，Windows 刪不掉；只刪檔案和 文件 資料夾）
    fs.mkdirSync(mcpDir, { recursive: true });
    for (const f of fs.readdirSync(mcpDir, { recursive: true, encoding: 'utf8' })) {
      const p = path.join(mcpDir, f);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) fs.rmSync(p);
    }
    for (const f of fs.readdirSync(mcpDir, { recursive: true, encoding: 'utf8' }).filter((f) => path.basename(f) === '文件'))
      fs.rmSync(path.join(mcpDir, f), { recursive: true, force: true });
    fs.mkdirSync(path.join(mcpDir, 'playwright'), { recursive: true });
    fs.writeFileSync(path.join(mcpDir, 'playwright', 'page-snapshot.yml'), '- generic: 舊的頁面\n');
    const dataDir = fs.mkdtempSync(path.join(root, 'data-'));
    const folder = path.join(dataDir, 'private');
    for (const d of ['工作', '筆記', '照片']) fs.mkdirSync(path.join(folder, d), { recursive: true });
    fs.writeFileSync(path.join(folder, '工作', '週報.md'), '# 週報\n- 完成伺服器更新\n');
    fs.writeFileSync(path.join(folder, '筆記', '待辦.txt'), '買牛奶\n繳電話費\n');
    const svc = new MastraService({ dataDir });
    svc.mcp = mgr;
    const events: ChatEvent[] = [];
    const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
      runner: svc.runner,
      resumer: svc.resumer,
      describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
    });
    const t0 = Date.now();
    const r = queue.send({
      text: QUESTION,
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
        ? [{ name: e.toolName, args: e.args, error: (results.get(e.toolCallId) as { isError?: boolean } | undefined)?.isError ?? false }]
        : [],
    );
    const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
    const thinking = ev.flatMap((e) => (e.type === 'reasoning' ? [e.text] : [])).join('');
    const inPrivate = findCsv(folder);
    const inMcp = findCsv(mcpDir);
    fs.writeFileSync(
      path.join(DATA, `${LABEL}-${n}.json`),
      JSON.stringify({ ask: QUESTION, calls, thinking, answer, inPrivate, inMcp }, null, 2),
    );
    const short = (c: (typeof calls)[number]) =>
      c.name.replace('mastra_workspace_', '').replace('playwright_browser_', 'pw:') +
      (/write_file|mkdir/.test(c.name) ? `(${String((c.args as { path?: string }).path)})` : '') +
      (c.error ? '✗' : '');
    const row = {
      次: n,
      秒: Math.round((Date.now() - t0) / 1000),
      工具: calls.map(short).join(' → ') || '（沒有）',
      存進授權資料夾: inPrivate.join('、') || '',
      存進MCP輸出: inMcp.join('、') || '',
      問使用者: !inPrivate.length && !inMcp.length && /[？?]/.test(answer),
      上網查: calls.some((c) => c.name.startsWith('playwright_')),
      回答開頭: answer.slice(0, 160),
    };
    rows.push(row);
    console.log('FINAL', JSON.stringify(row));
    fs.writeFileSync(`${DIR}/out-${LABEL}.json`, `${JSON.stringify({ 改法: LABEL, 每次: rows }, null, 2)}\n`);
  }
});
