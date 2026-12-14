// 技術驗證 75：使用者說「記住…」，gemma 回答「已更新工作記憶」，但沒有呼叫 updateWorkingMemory，設定頁的長期記憶是空的（2026-12-11 使用者 dev 試用）
// 跟 App 一樣：MastraService（Workspace、內建工具、現在時間、記憶）＋ChatQueue；不開 MCP；深度思考打開（使用者截圖有「已思考」）
// A：使用者原句（對回答方式的要求）；B：對照組「我住台北」（指示裡的例子）。各 5 次，每次新的個人檔案（記憶從空的開始）
// 第 2 輪 C：同 A，但有 25 個假的 MCP 工具（超過 20 個，App 打開 Mastra 的工具搜尋；使用者那段對話上一則用過 load_tool）
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/75-memory-not-saved/vitest.config.ts
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createTool } from '@mastra/core/tools';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { z } from 'zod';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/75-memory-not-saved';
const RUNS = process.env.SPIKE_ROUND === '3' ? 10 : 5;
const QUESTIONS = {
  A: '不用，但是記住，我不喜歡每次回答都以過去的對話作為依據，需要實際的符合目前時間依據的回答',
  B: '記住，我住台北',
  C: '不用，但是記住，我不喜歡每次回答都以過去的對話作為依據，需要實際的符合目前時間依據的回答',
} as const;
// 第 3 輪：A、C 各 10 次，確認第 1、2 輪的差別不是巧合
const ROUND: Q[] = process.env.SPIKE_ROUND === '3' ? ['A', 'C'] : process.env.SPIKE_ROUND === '2' ? ['C'] : ['A', 'B'];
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

// 轉送站：把每組第一個請求存進 data/（看記憶的指示放在哪、怎麼寫）
let saveNext: string | null = null;
let proxy: http.Server;
let proxyUrl = '';
function startProxy() {
  proxy = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'POST' && body && saveNext) {
      const j = JSON.parse(body) as { stream?: boolean };
      if (j.stream) {
        fs.writeFileSync(saveNext, JSON.stringify(j, null, 2));
        saveNext = null;
      }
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

let svc: MastraService;
let dataDir: string;
let folder: string;
beforeAll(async () => {
  await startProxy();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike75-'));
  folder = path.join(dataDir, '文件');
  fs.mkdirSync(folder);
  svc = new MastraService({ dataDir });
  // 假的 MCP：25 個工具、都「允許」（只用到 MastraService 呼叫的三個方法）
  const fakeTools = Object.fromEntries(
    Array.from({ length: 25 }, (_, i) => [
      `notes_tool${i + 1}`,
      createTool({
        id: `notes_tool${i + 1}`,
        description: `Notes workspace action #${i + 1} (search, fetch or update pages)`,
        inputSchema: z.object({ query: z.string() }),
        execute: async () => ({ ok: true }),
      }),
    ]),
  );
  svc.mcp = {
    toolsFor: (ids: readonly string[]) => (ids.length ? fakeTools : {}),
    ask: () => () => undefined,
    cancelParked: () => {},
  } as never;
});
afterAll(() => proxy?.close());

const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: MODEL,
  url: proxyUrl,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

const rows: Record<string, unknown>[] = [];
afterAll(() => {
  const sum = (q: Q) => {
    const r = rows.filter((x) => x.q === q);
    return {
      呼叫記憶工具: `${r.filter((x) => x.called).length}/${r.length}`,
      記憶裡有東西: `${r.filter((x) => x.記憶).length}/${r.length}`,
      沒呼叫但說記住了: `${r.filter((x) => !x.called && x.claims).length}/${r.length}`,
    };
  };
  const file = process.env.SPIKE_ROUND === '3' ? 'out-round3.json' : ROUND.includes('C') ? 'out-round2.json' : 'out.json';
  fs.writeFileSync(`${DIR}/${file}`, JSON.stringify({ 摘要: Object.fromEntries(ROUND.map((q) => [q, sum(q)])), 每次: rows }, null, 2));
});

async function once(q: Q, n: number) {
  saveNext = n === 1 ? `${DIR}/data/request-${q}.json` : null;
  const resourceId = `p-${q}-${n}`;
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const t0 = Date.now();
  const r = queue.send({
    text: QUESTIONS[q],
    resourceId,
    llm: llm(),
    maxSteps: 20,
    nickname: '測試者',
    assistantName: '',
    folders: [folder],
    appDataDir: dataDir,
    ...(q === 'C' ? { mcpServers: ['notes'] } : {}),
  } as AgentChatSendArgs);
  for (let i = 0; i < 2400 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++)
    await new Promise((x) => setTimeout(x, 50));
  const mine = events.filter((e) => e.runId === r.runId);
  const calls = mine.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : []));
  let text = '';
  let think = '';
  for (const e of mine) {
    if (e.type === 'text') text += e.text;
    if (e.type === 'reasoning') think += e.text;
  }
  const row = {
    q,
    n,
    工具: calls.join(' → ') || '（沒有）',
    called: calls.includes('updateWorkingMemory'),
    claims: /記住|記錄|記下|記憶/.test(text),
    記憶: await svc.getMemory(resourceId),
    回答: text.trim().slice(0, 200),
    思考結尾: think.trim().slice(-300),
    sec: ((Date.now() - t0) / 1000).toFixed(1),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}

describe('技術驗證 75', () => {
  for (const q of ROUND)
    it(`${q}：${QUESTIONS[q]}`, { timeout: 900_000 }, async () => {
      for (let i = 1; i <= RUNS; i++) await once(q, i);
    });
});
