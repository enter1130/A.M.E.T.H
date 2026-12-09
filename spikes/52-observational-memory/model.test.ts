// 技術驗證 52 第三輪：觀察記憶的「整理用的模型」在 App 裡拿不拿得到（只用假伺服器，不連公司的模型伺服器）
// 讀原始碼（@mastra/memory 1.41.3）看到的：
//   - 整理時用的是這一步開始時就拿到的模型物件（processInputStep 的 actorModelContext），不是回答結束後才去找
//   - 但 model: 'auto' 遇到官方提供者會換成便宜的型號（anthropic → claude-haiku-4-5、openai → gpt-6-luna、deepseek → deepseek-v4-flash），
//     用型號名稱交給 Mastra 的模型路由，Key 從環境變數拿；App 的 Key 不在環境變數
// 做法：照 App 流程（ChatQueue＋MastraService），觀察記憶在測試裡打開（mock @mastra/memory）
//   官方提供者用 DeepSeek（OpenAI 相容格式，轉得到假伺服器）：fetch 把 api.deepseek.com 轉到本機的假伺服器
//   假伺服器：整理的請求等 3 秒才回（看回答結束後背景還在整理時會不會出事），主要的請求馬上回
//   D1 DeepSeek、model 用預設的 auto
//   D2 DeepSeek、model 指定成「這次回答用的模型」（函式，從 App 的 live 拿）
//   D3 自訂網址、auto；舊對話少於門檻，只會在背景先整理（buffer），回答先結束
//   D4 Anthropic、D5 OpenAI，auto：假伺服器不會回它們的格式（回 400），只看整理的請求用哪個型號、哪把 Key
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/52-observational-memory/vitest.config.ts model
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { resolveAutoModelId } from '@mastra/memory';
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const om = vi.hoisted(() => ({ cfg: undefined as unknown }));
vi.mock('@mastra/memory', async (orig) => {
  const m = (await orig()) as typeof import('@mastra/memory');
  class Memory extends m.Memory {
    constructor(o: ConstructorParameters<typeof m.Memory>[0]) {
      super(om.cfg ? { ...o, options: { ...o?.options, observationalMemory: om.cfg as never } } : o);
    }
  }
  return { ...m, Memory };
});

const DIR = 'spikes/52-observational-memory';
const PROFILE = 'work';
for (const k of ['GOOGLE_GENERATIVE_AI_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY']) delete process.env[k];

// ---- 假伺服器 ----
let tag = '';
let runEndedAt = 0;
const reqs: Record<string, unknown>[] = [];
let inFlight = 0;
let lastDone = Date.now();
let server: http.Server;
let base = '';
const OBS = '<observations>\nDate: Dec 9, 2026\n* 🔴 (10:00) User is going to Taichung on Dec 17, staying at 綠光旅店.\n</observations>';
function startServer() {
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? (JSON.parse(raw) as { stream?: boolean; model?: string; messages?: { role: string; content: unknown }[] }) : {};
    const sys = (body.messages ?? []).filter((m) => m.role === 'system').map((m) => JSON.stringify(m.content)).join('');
    const kind = /memory consciousness|observ/i.test(sys) && !/個人助理/.test(sys) ? 'observer' : /個人助理/.test(sys) ? 'main' : 'other';
    inFlight++;
    const at = Date.now();
    reqs.push({ tag, kind, path: req.url, model: body.model, auth: String(req.headers.authorization ?? req.headers['x-api-key'] ?? '').slice(0, 14), 回答結束後才送: runEndedAt > 0 && at > runEndedAt });
    if (!String(req.url).endsWith('/chat/completions')) {
      (reqs.at(-1) as Record<string, unknown>).kind = /memory consciousness/i.test(raw) ? 'observer' : /個人助理/.test(raw) ? 'main' : 'other';
      inFlight--;
      lastDone = Date.now();
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'spike: not supported', type: 'invalid_request_error' } }));
      return;
    }
    // 型號 obsfail：整理的請求回 500（模擬整理失敗），主要的照常
    if (kind === 'observer' && body.model === 'obsfail') {
      inFlight--;
      lastDone = Date.now();
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'spike: observer failed', type: 'server_error' } }));
      return;
    }
    if (kind === 'observer') await new Promise((r) => setTimeout(r, 3000));
    const text = kind === 'observer' ? OBS : kind === 'main' ? '好的，你 12/17 去台中，住綠光旅店。' : '出差';
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    } else {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (delta: unknown, finish: string | null) =>
        res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      send({ role: 'assistant', content: text }, null);
      send({}, 'stop');
      res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: body.model, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    }
    inFlight--;
    lastDone = Date.now();
  });
  return new Promise<void>((ok) =>
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      ok();
    }),
  );
}

// 官方 DeepSeek 的網址轉到假伺服器；其他對外連線記下來（不放行）
const stray: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  for (const host of ['https://api.deepseek.com', 'https://api.anthropic.com', 'https://api.openai.com'])
    if (u.startsWith(host)) return realFetch(base + '/v1' + u.slice(host.length).replace(/^\/v1/, ''), init);
  if (!u.startsWith(base)) {
    stray.push(u);
    return Promise.reject(new Error('spike：不放行的對外連線 ' + u));
  }
  return realFetch(input as never, init);
}) as typeof fetch;

// Mastra 的日誌（觀察記憶在背景出錯時寫在這裡）
const logs: string[] = [];
for (const k of ['error', 'warn'] as const) {
  const orig = console[k].bind(console);
  vi.spyOn(console, k).mockImplementation((...a: unknown[]) => {
    logs.push(`[${tag}] ${k}: ${a.map((x) => (x instanceof Error ? x.message : typeof x === 'string' ? x : JSON.stringify(x))).join(' ').slice(0, 400)}`);
    orig(...a);
  });
}

const DOC = fs.readFileSync('docs/07-工具.md', 'utf8').replace(/\r/g, '');
async function seed(svc: MastraService, threadId: string, turns: number) {
  const mem = (svc as unknown as { memory: { createThread: Function; saveMessages: Function } }).memory;
  await mem.createThread({ threadId, resourceId: PROFILE, title: '出差' });
  const msgs: unknown[] = [];
  let t = Date.now() - 6 * 3600_000;
  const add = (role: 'user' | 'assistant', text: string) =>
    msgs.push({ id: crypto.randomUUID(), role, createdAt: new Date((t += 5 * 60_000)), threadId, resourceId: PROFILE, content: { format: 2, parts: [{ type: 'text', text }] } });
  add('user', '我 12/17 要去台中出差，住綠光旅店。');
  add('assistant', '好的，記下了。');
  for (let i = 0; i < turns; i++) {
    add('user', `幫我看這段文件：\n\n${DOC.slice(3000 + i * 1500, 4500 + i * 1500)}`);
    add('assistant', '好的，看完了。');
  }
  await mem.saveMessages({ messages: msgs });
}

async function waitIdle(ms = 5_000) {
  for (let i = 0; i < 400; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (inFlight === 0 && Date.now() - lastDone > ms) return;
  }
}

const out: Record<string, unknown> = {};
beforeAll(startServer);
afterAll(() => {
  server?.close();
  fs.writeFileSync(`${DIR}/out-model.json`, JSON.stringify({ ...out, 請求: reqs, 不放行的對外連線: stray, 日誌: logs }, null, 2));
});

async function run(name: string, cfg: (svc: MastraService) => unknown, llm: LlmConfig, turns: number) {
  tag = name;
  runEndedAt = 0;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike52m-'));
  // 建 MastraService 前要先有設定；D2 的函式要用到 svc，所以先放一個會晚一點才讀的包裝
  let svc!: MastraService;
  om.cfg = cfg({ get live() { return (svc as unknown as { live: Map<string, { model: unknown }> }).live; } } as never);
  svc = new MastraService({ dataDir });
  const threadId = crypto.randomUUID();
  await seed(svc, threadId, turns);
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const r = queue.send({ threadId, text: '我出差住哪？', resourceId: PROFILE, llm, maxSteps: 5, nickname: '測試者', assistantName: '', folders: [], appDataDir: dataDir } as AgentChatSendArgs);
  for (let i = 0; i < 1200 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++) await new Promise((x) => setTimeout(x, 50));
  runEndedAt = Date.now();
  await waitIdle();
  const mine = events.filter((e) => e.runId === r.runId);
  let answer = '';
  for (const e of mine) if (e.type === 'text') answer += e.text;
  const db = createClient({ url: 'file:' + path.join(dataDir, 'assistant.db').replace(/\\/g, '/') });
  const rec = (await db.execute('select activeObservations, bufferedObservationChunks, pendingMessageTokens, observationTokenCount from mastra_observational_memory')).rows[0];
  db.close();
  out[name] = {
    結束: mine.find((e) => e.type === 'finish'),
    事件種類: [...new Set(mine.map((e) => e.type))],
    錯誤: mine.filter((e) => e.type === 'error'),
    回答: answer,
    筆記: rec?.activeObservations ?? null,
    背景先整理好的: rec?.bufferedObservationChunks ? String(rec.bufferedObservationChunks).slice(0, 300) : null,
    還沒整理的token: rec?.pendingMessageTokens ?? null,
  };
  console.log(name, JSON.stringify(out[name]).slice(0, 800));
}

const deepseek = (): LlmConfig => ({ kind: 'deepseek' as never, providerName: 'DeepSeek', model: 'deepseek-chat', apiKey: 'sk-user-key', vision: false, reasoning: false });
const custom = (): LlmConfig => ({ kind: 'openai-compatible', providerName: 'spike', model: 'fake', url: base + '/v1', apiKey: 'sk-custom', vision: false, reasoning: false });
const SMALL = { messageTokens: 2_000 };

describe('技術驗證 52 第三輪：整理用的模型', () => {
  it('auto 會選哪個型號（不連線）', () => {
    out.auto選的型號 = Object.fromEntries(
      ['anthropic/claude-sonnet-4-6', 'openai/gpt-4.1', 'deepseek/deepseek-chat', 'google/gemini-2.5-pro', 'openrouter/x/y', 'custom/gemma4-26b'].map((id) => [id, resolveAutoModelId(id) ?? '（沒有：用主模型）']),
    );
    console.log(out.auto選的型號);
  });
  it('D1 DeepSeek、auto', () => run('D1', () => ({ observation: SMALL }), deepseek(), 10));
  it('D2 DeepSeek、指定成這次回答的模型', () =>
    run(
      'D2',
      (s) => ({
        model: ({ requestContext }: { requestContext: { get(k: string): unknown } }) => {
          const live = (s as unknown as { live: Map<string, { model: unknown }> }).live;
          const runId = requestContext.get('runId') as string;
          const m = live.get(runId)?.model;
          logs.push(`[${tag}] 整理用的模型：runId=${runId} 找到=${!!m}`);
          if (!m) throw new Error('整理用的模型找不到（回答已經結束）');
          return m;
        },
        observation: SMALL,
      }),
      deepseek(),
      10,
    ));
  it('D4 Anthropic、auto（只看請求）', () => run('D4', () => ({ observation: SMALL }), { kind: 'anthropic' as never, providerName: 'Anthropic', model: 'claude-sonnet-4-6', apiKey: 'sk-user-key', vision: false, reasoning: false }, 10));
  it('D5 OpenAI、auto（只看請求）', () => run('D5', () => ({ observation: SMALL }), { kind: 'openai' as never, providerName: 'OpenAI', model: 'gpt-4.1', apiKey: 'sk-user-key', vision: false, reasoning: false }, 10));
  // D4、D5 整理失敗時回答直接結束、沒有錯誤（畫面顯示「沒寫出回答」）：D6 改 failurePolicy: 'continue'（Mastra 原生）看會不會照常回答
  it('D6 自訂網址、整理失敗、failurePolicy continue', () =>
    run('D6', () => ({ observation: { ...SMALL, failurePolicy: 'continue', maxRetries: 0 } }), { ...custom(), model: 'obsfail' }, 10));
  it('D7 自訂網址、整理失敗、預設 abort', () =>
    run('D7', () => ({ observation: { ...SMALL, maxRetries: 0 } }), { ...custom(), model: 'obsfail' }, 10));
  it('D3 自訂網址、auto、只在背景先整理', () => run('D3', () => ({ observation: { messageTokens: 8_000 } }), custom(), 3));
});
