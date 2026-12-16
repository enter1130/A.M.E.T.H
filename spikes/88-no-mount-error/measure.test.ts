// 技術驗證 88：寫到不存在的資料夾（使用者說「存成 /文件/餐廳.csv」，沒有 /文件 這個授權資料夾）時，
// Mastra 的錯誤只有「No mount for path: /文件/餐廳.csv」，gemma 一直換路徑試（每次 3～4 次）。
// 技術驗證 87：檔案 MCP 的錯誤列出可以存的地方，路徑錯誤每次只有 1 次。
// 比：現況（App 現在的程式，/MCP輸出 已經擋住）、列出（錯誤改成說授權資料夾在哪）。
// 列出只在這個驗證裡改 CompositeFilesystem 的錯誤（App 程式不改；App 要改時用繼承 CompositeFilesystem、Workspace 的 filesystem）。
// 條件跟技術驗證 86 一樣：開 playwright，授權資料夾叫 private，/MCP輸出 掛著
// 執行：PowerShell，專案根目錄 $env:LABEL='列出'; $env:TIMES='5'; npx.cmd vitest run -c spikes/88-no-mount-error/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';
import { CompositeFilesystem } from '@mastra/core/workspace';

const DIR = 'spikes/88-no-mount-error';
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
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike88-'));
const mcpDir = path.join(root, 'tmp', 'mcp');

// 列出：不在任何資料夾裡的路徑，錯誤說授權資料夾在哪（/附件、/MCP輸出 不算授權資料夾）
if (LABEL === '列出') {
  const proto = CompositeFilesystem.prototype as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  for (const m of ['readFile', 'writeFile', 'appendFile', 'deleteFile', 'copyFile', 'moveFile', 'readdir', 'mkdir', 'rmdir', 'stat']) {
    const orig = proto[m]!;
    proto[m] = async function (this: CompositeFilesystem, ...a: unknown[]) {
      try {
        return await orig.apply(this, a);
      } catch (e) {
        if (!(e instanceof Error)) throw e;
        const hit = /^No mount for (?:path|source|dest): (.*)$/.exec(e.message);
        if (!hit) throw e;
        const folders = this.mountPaths.filter((p) => p !== '/附件' && p !== '/MCP輸出');
        // 只改訊息文字，錯誤的種類、代碼照原本的（Mastra 列出 . 時靠它判斷）
        e.message = `「${hit[1]}」不在授權資料夾裡。` + (folders.length ? `授權資料夾：${folders.join('、')}` : '目前沒有授權資料夾');
        throw e;
      }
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
