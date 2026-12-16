// 技術驗證 85 第 2 輪：使用者的對話紀錄顯示，gemma 是被 App 自己加的兩句話誤導（以為附了圖、假裝看到圖編資料）：
//   提問前面的「（App 附上的資訊，不是使用者說的）現在時間：…」、最上面指示的「目前的設定可以看圖片。」
// 比三種（轉送站改請求，App 程式不改）：現況、拿掉標記、拿掉兩句（標記和「可以看圖片」都拿掉）
// 都開 playwright（使用者開著的），問題用使用者的原句，授權資料夾叫 private（暫存資料夾，放幾個無關的假檔案）
// 執行：PowerShell，專案根目錄 $env:LABEL='現況'; $env:TIMES='5'; npx.cmd vitest run -c spikes/85-unverified-facts/vitest.config.ts round2
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';

const DIR = 'spikes/85-unverified-facts';
const DATA = path.join(DIR, 'data');
const LABEL = String(process.env.LABEL ?? '現況');
const TIMES = Number(process.env.TIMES ?? 5);
const QUESTION = '把台北三家餐廳的名稱和評分存成 private/文件/餐廳.csv';
const PROFILE = 'p';
const TAG = '（App 附上的資訊，不是使用者說的）';
const VISION_ON = '目前的設定可以看圖片。';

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

// ---- 轉送站：照 LABEL 改請求裡的那兩句 ----
let proxy: http.Server;
let proxyUrl = '';
let rewrites = 0;
function startProxy() {
  proxy = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'POST' && body) {
      const before = body;
      const j = JSON.parse(body);
      body = JSON.stringify(j);
      if (LABEL !== '現況') body = body.split(TAG).join('');
      if (LABEL === '拿掉兩句') body = body.split(VISION_ON).join('');
      if (body !== JSON.stringify(JSON.parse(before))) rewrites++;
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
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike85b-'));

beforeAll(async () => {
  await startProxy();
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = path.join(root, 'tmp', 'mcp');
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

/** 思考裡以為有圖、有附件 */
const THINKS_ATTACHED = /image|圖片|附件|附上|attach/i;

it(`App 加的兩句（${LABEL}）`, async () => {
  fs.mkdirSync(DATA, { recursive: true });
  const rows: Record<string, unknown>[] = [];
  for (let n = 1; n <= TIMES; n++) {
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
    const calls = ev.flatMap((e) => (e.type === 'toolCall' ? [{ id: e.toolCallId, name: e.toolName, args: e.args }] : []));
    const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
    const thinking = ev.flatMap((e) => (e.type === 'reasoning' ? [e.text] : [])).join('');
    const csvFile = path.join(folder, '文件', '餐廳.csv');
    const csv = fs.existsSync(csvFile) ? fs.readFileSync(csvFile, 'utf8') : '';
    const browsed = calls.some((c) => c.name.startsWith('playwright_'));
    fs.writeFileSync(path.join(DATA, `r2-${LABEL}-${n}.json`), JSON.stringify({ ask: QUESTION, calls, thinking, answer, csv }, null, 2));
    const row = {
      次: n,
      秒: Math.round((Date.now() - t0) / 1000),
      工具: calls.map((c) => c.name.replace('mastra_workspace_', '').replace('playwright_browser_', 'pw:')).join(' → ') || '（沒有）',
      思考以為有圖或附件: THINKS_ATTACHED.test(thinking),
      上網查: browsed,
      沒查就存檔: !!csv && !browsed,
      查了存檔: !!csv && browsed,
      問使用者: !csv && /[？?]/.test(answer),
      回答開頭: answer.slice(0, 140),
    };
    rows.push(row);
    console.log('FINAL', JSON.stringify(row));
    fs.writeFileSync(`${DIR}/out-r2-${LABEL}.json`, `${JSON.stringify({ 改法: LABEL, 改了幾個請求: rewrites, 每次: rows }, null, 2)}\n`);
  }
});
