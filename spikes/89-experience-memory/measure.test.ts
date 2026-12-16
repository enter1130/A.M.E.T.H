// 技術驗證 89：累積經驗（使用者：讓它記住失敗的原因，之後降低失敗）。
// App 從實際的失敗自動記下「哪個工具、什麼錯誤、下一步怎麼做成功」，放在提問前面那則（跟現在時間一起，不影響前綴快取）。
// 比：無經驗（App 現在的程式）、有經驗（轉送站在「現在時間：…」那則後面加上今天的三條經驗，App 程式不改）
// 兩個情境（都開 playwright，授權資料夾叫 private）：
//   存檔：「把台北三家餐廳的名稱和評分存成 /文件/餐廳.csv」（會碰到：沒載入就呼叫、寫到不存在的資料夾）
//   比對：「比對 private/文件 裡的 餐廳2.csv 和 餐廳3.csv…」（使用者那次在計算裡寫了 require）
// 執行：PowerShell，專案根目錄 $env:SCEN='存檔'; $env:LABEL='有經驗'; $env:TIMES='5'; npx.cmd vitest run -c spikes/89-experience-memory/vitest.config.ts
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';

const DIR = 'spikes/89-experience-memory';
const DATA = path.join(DIR, 'data');
const LABEL = String(process.env.LABEL ?? '無經驗');
const SCEN = String(process.env.SCEN ?? '存檔');
const TIMES = Number(process.env.TIMES ?? 5);
const QUESTIONS: Record<string, string> = {
  存檔: '把台北三家餐廳的名稱和評分存成 /文件/餐廳.csv',
  比對: '比對 private/文件 裡的 餐廳2.csv 和 餐廳3.csv，列出兩個檔案共同的餐廳和不同的餐廳',
};
const QUESTION = QUESTIONS[SCEN]!;
const PROFILE = 'p';

/** 今天實際碰到的三種失敗，照「工具、錯誤、下一步怎麼做成功」記（App 能從工具結果自動記下的內容） */
const EXPERIENCE = `之前用工具時的經驗（從失敗中學到的）：
- 呼叫 playwright_browser_evaluate 前沒有先用 load_tool 載入 → 「Tool not found」；先用 load_tool 載入，下一步才成功。
- mastra_workspace_write_file 寫到 /文件/餐廳.csv → 「不在授權資料夾裡」；改寫到 /private/文件/餐廳.csv 才成功。
- execute_typescript 裡用 require('fs') 讀檔 → 「'require' is not defined」；改用 mastra_workspace_read_file 讀檔才成功。`;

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

// ---- 轉送站：有經驗時，在「現在時間：…」那則後面加上經驗 ----
let proxy: http.Server;
let proxyUrl = '';
let rewrites = 0;
function startProxy() {
  proxy = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'POST' && body && LABEL === '有經驗') {
      const j = JSON.parse(body) as { messages?: { role: string; content: unknown }[] };
      for (const m of j.messages ?? [])
        if (m.role === 'user' && typeof m.content === 'string' && m.content.startsWith('現在時間：')) {
          m.content = `${m.content}\n${EXPERIENCE}`;
          rewrites++;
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

const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: String(env.MODEL_ID).replace(/^[^/]+\//, ''),
  url: proxyUrl,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

let mgr: McpManager;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike89-'));
const mcpDir = path.join(root, 'tmp', 'mcp');

beforeAll(async () => {
  await startProxy();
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
  proxy?.close();
});

it(`累積經驗（${SCEN}・${LABEL}）`, async () => {
  fs.mkdirSync(DATA, { recursive: true });
  const rows: Record<string, unknown>[] = [];
  for (let n = 1; n <= TIMES; n++) {
    const dataDir = fs.mkdtempSync(path.join(root, 'data-'));
    const folder = path.join(dataDir, 'private');
    for (const d of ['工作', '筆記', '照片']) fs.mkdirSync(path.join(folder, d), { recursive: true });
    fs.writeFileSync(path.join(folder, '工作', '週報.md'), '# 週報\n- 完成伺服器更新\n');
    fs.writeFileSync(path.join(folder, '筆記', '待辦.txt'), '買牛奶\n繳電話費\n');
    if (SCEN === '比對') {
      fs.mkdirSync(path.join(folder, '文件'));
      fs.writeFileSync(path.join(folder, '文件', '餐廳2.csv'), '﻿名稱,評分\n老井極上燒肉,4.9\n享鴨,4.8\n鼎泰豐,4.5\n');
      fs.writeFileSync(path.join(folder, '文件', '餐廳3.csv'), '﻿名稱,評分\nCozy Taipei餐酒館,5.0\n鼎泰豐,4.5\nRange Bistrokaya,4.8\n');
    }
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
    const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
    const thinking = ev.flatMap((e) => (e.type === 'reasoning' ? [e.text] : [])).join('');
    const saved =
      SCEN === '存檔'
        ? fs.readdirSync(folder, { recursive: true, encoding: 'utf8' }).filter((f) => /餐廳.*\.csv$/i.test(f))
        : [];
    fs.writeFileSync(path.join(DATA, `${SCEN}-${LABEL}-${n}.json`), JSON.stringify({ ask: QUESTION, calls, thinking, answer, saved }, null, 2));
    const fails = calls.filter((c) => c.error);
    const kind = (c: (typeof calls)[number]) =>
      /not found/i.test(c.result) ? '沒載入' : /不在授權資料夾/.test(c.result) ? '路徑' : /require/.test(c.result) ? 'require' : '其他';
    const short = (c: (typeof calls)[number]) =>
      c.name.replace('mastra_workspace_', '').replace('playwright_browser_', 'pw:') +
      (/write_file|mkdir/.test(c.name) ? `(${String((c.args as { path?: string }).path)})` : '') +
      (c.error ? `✗${kind(c)}` : '');
    const row = {
      次: n,
      秒: Math.round((Date.now() - t0) / 1000),
      步數: calls.length,
      失敗: fails.length,
      失敗種類: fails.map(kind).join('、'),
      工具: calls.map(short).join(' → ') || '（沒有）',
      存檔: saved.join('、'),
      上網查: calls.some((c) => c.name.startsWith('playwright_')),
      思考提到經驗: /經驗|之前.*失敗|learned|previous(ly)? fail/i.test(thinking),
      回答開頭: answer.slice(0, 200),
    };
    rows.push(row);
    console.log('FINAL', JSON.stringify(row));
    fs.writeFileSync(
      `${DIR}/out-${SCEN}-${LABEL}.json`,
      `${JSON.stringify({ 情境: SCEN, 改法: LABEL, 改了幾個請求: rewrites, 每次: rows }, null, 2)}\n`,
    );
  }
});
