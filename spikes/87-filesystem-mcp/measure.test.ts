// 技術驗證 87（使用者：要不要直接不要用內建，改成 MCP）：檔案工具改用官方的檔案 MCP（@modelcontextprotocol/server-filesystem，
// 只開放 private 資料夾），App 內建的檔案工具不給（不傳授權資料夾、MCP 工作資料夾一開始是空的 → 沒有 Workspace）。
// 跟技術驗證 86「擋住」（現在的程式）比：同一句「存成 /文件/餐廳.csv」、開著 playwright、各 5 次
// 執行：PowerShell，專案根目錄 $env:TIMES='5'; npx.cmd vitest run -c spikes/87-filesystem-mcp/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';

const DIR = 'spikes/87-filesystem-mcp';
const DATA = path.join(DIR, 'data');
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

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike87-'));
const mcpDir = path.join(root, 'tmp', 'mcp');
// 授權資料夾（檔案 MCP 只開放這個），每次清空重放
const folder = path.join(root, 'private');
let mgr: McpManager;
let toolCount = 0;

beforeAll(async () => {
  fs.mkdirSync(folder, { recursive: true });
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = mcpDir;
  mgr.configure([
    { id: 'pw', name: 'playwright', type: 'local', command: 'npx', args: ['@playwright/mcp@latest'], permissions: { '*': 'allow' } } as McpServerConfig,
    {
      id: 'fs',
      name: 'filesystem',
      type: 'local',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-filesystem', folder],
      permissions: { '*': 'allow' },
    } as McpServerConfig,
  ]);
  const tools = await mgr.toolsFor(['pw', 'fs'], { signal: new AbortController().signal } as never, PROFILE);
  toolCount = Object.keys(tools).length;
  // 連上之後拿掉工作資料夾：MastraService 就不會掛 /MCP輸出（App 內建的檔案工具一個都不給）。只影響「檔案實際位置」的標註
  mgr.workDir = undefined;
  const names = Object.keys(tools);
  console.log('TOOLS', toolCount, names.filter((n) => !n.startsWith('playwright')).join(', '));
  if (!names.some((n) => n.startsWith('playwright')) || !names.some((n) => /write_file/.test(n)))
    throw new Error('MCP 沒有連上');
});
afterAll(async () => {
  await mgr?.closeAll();
});

function findCsv(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => /餐廳.*\.csv$/i.test(f));
}

it('檔案工具改用檔案 MCP', async () => {
  fs.mkdirSync(DATA, { recursive: true });
  const rows: Record<string, unknown>[] = [];
  for (const f of fs.readdirSync(DATA)) if (f.startsWith('mcp-')) fs.rmSync(path.join(DATA, f));
  for (let n = 1; n <= TIMES; n++) {
    // 授權資料夾：清空、放幾個無關的檔案（跟技術驗證 86 一樣）
    for (const f of fs.readdirSync(folder)) fs.rmSync(path.join(folder, f), { recursive: true, force: true });
    for (const d of ['工作', '筆記', '照片']) fs.mkdirSync(path.join(folder, d), { recursive: true });
    fs.writeFileSync(path.join(folder, '工作', '週報.md'), '# 週報\n- 完成伺服器更新\n');
    fs.writeFileSync(path.join(folder, '筆記', '待辦.txt'), '買牛奶\n繳電話費\n');
    const dataDir = fs.mkdtempSync(path.join(root, 'data-'));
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
      folders: [],
      appDataDir: dataDir,
      mcpServers: ['pw', 'fs'],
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
              result: JSON.stringify(results.get(e.toolCallId)?.result ?? '').slice(0, 400),
            },
          ]
        : [],
    );
    const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
    const thinking = ev.flatMap((e) => (e.type === 'reasoning' ? [e.text] : [])).join('');
    const saved = findCsv(folder);
    fs.writeFileSync(path.join(DATA, `mcp-${n}.json`), JSON.stringify({ ask: QUESTION, calls, thinking, answer, saved }, null, 2));
    const short = (c: (typeof calls)[number]) =>
      c.name.replace('filesystem_', 'fs:').replace('playwright_browser_', 'pw:') +
      (/write_file|create_directory/.test(c.name) ? `(${String((c.args as { path?: string }).path)})` : '') +
      (c.error ? '✗' : '');
    const row = {
      次: n,
      秒: Math.round((Date.now() - t0) / 1000),
      步數: calls.length,
      失敗: calls.filter((c) => c.error).length,
      工具: calls.map(short).join(' → ') || '（沒有）',
      存進授權資料夾: saved.join('、'),
      上網查: calls.some((c) => c.name.startsWith('playwright_')),
      回答開頭: answer.slice(0, 160),
    };
    rows.push(row);
    console.log('FINAL', JSON.stringify(row));
    fs.writeFileSync(`${DIR}/out-mcp.json`, `${JSON.stringify({ 工具數: toolCount, 每次: rows }, null, 2)}\n`);
  }
});
