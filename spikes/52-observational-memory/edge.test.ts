// 技術驗證 52 第四輪：打開觀察記憶前，把會出事的情況都用假伺服器跑一次（不連公司的模型伺服器）
// E1 整理的請求本身太長：假伺服器對超過 N 字的整理請求回 SGLang 的「太長」400 → 會不會拆開、還是每題都失敗
// E2 整理失敗、預設重試次數（failurePolicy: 'continue'）：整理的請求一直回 500，「正在整理」會卡多久
// E3 整理到一半按停止：停得多快、存下來的回答長怎樣
// E4 伺服器回「太長」、自動整理後重送：會送出哪些標記（畫面要不要顯示那一行）
// E5 反思（筆記太多時再濃縮）：門檻調很小讓它跑一次，看標記和設定
// E6 每次請求帶的門檻（messageTokens）會不會生效（建構時設很大、請求時設小）
// E7 每次請求帶 observationalMemory: false 能不能關掉（關掉後不整理、請求裡沒有筆記；再打開接著用）
// E8 App 的模型物件 provider / modelId 長怎樣（auto 為什麼沒換型號）
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/52-observational-memory/vitest.config.ts edge
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { createModel } from '../../packages/core/src/model.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { Translator } from '../../packages/core/src/translate.js';

const om = vi.hoisted(() => ({ cfg: undefined as unknown, perRequest: undefined as unknown }));
vi.mock('@mastra/memory', async (orig) => {
  const m = (await orig()) as typeof import('@mastra/memory');
  class Memory extends m.Memory {
    constructor(o: ConstructorParameters<typeof m.Memory>[0]) {
      super(om.cfg ? { ...o, options: { ...o?.options, observationalMemory: om.cfg as never } } : o);
    }
  }
  return { ...m, Memory };
});
// E6、E7：每次請求的記憶設定多帶 observationalMemory（App 的 memory.options 是 { messageHistory }）
vi.mock('@mastra/core/agent', async (orig) => {
  const m = (await orig()) as typeof import('@mastra/core/agent');
  const stream = m.Agent.prototype.stream;
  m.Agent.prototype.stream = function (this: unknown, msgs: unknown, opts: Record<string, unknown> | undefined) {
    if (om.perRequest !== undefined && opts?.memory) {
      const mem = opts.memory as { options?: Record<string, unknown> };
      opts = { ...opts, memory: { ...mem, options: { ...mem.options, observationalMemory: om.perRequest } } };
    }
    return stream.call(this, msgs as never, opts as never);
  } as typeof stream;
  return m;
});

const DIR = 'spikes/52-observational-memory';
const PROFILE = 'work';
for (const k of ['GOOGLE_GENERATIVE_AI_API_KEY', 'DEEPSEEK_API_KEY', 'OPENAI_API_KEY', 'ANTHROPIC_API_KEY']) delete process.env[k];

// ---- 假伺服器 ----
const B = {
  observerMaxChars: 0,
  observer500: false,
  observerDelayMs: 0,
  mainFail400Once: false,
};
const SGLANG_TOO_LONG = {
  object: 'error',
  message:
    "Input length (140000 tokens) exceeds the maximum allowed length (131066 tokens). This model's maximum context length is 131066 tokens on this server. Use a shorter input or enable --allow-auto-truncate.",
  type: 'BadRequest',
  param: null,
  code: 400,
};
let tag = '';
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
    const kind = /observation reflections/.test(sys) ? 'reflector' : /memory consciousness/.test(sys) ? 'observer' : /個人助理/.test(sys) ? 'main' : 'other';
    inFlight++;
    const t0 = Date.now();
    const row: Record<string, unknown> = { tag, kind, chars: raw.length, at: t0 };
    reqs.push(row);
    const done = () => {
      inFlight--;
      lastDone = Date.now();
      row.ms = Date.now() - t0;
    };
    const json = (code: number, obj: unknown) => {
      row.status = code;
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(JSON.stringify(obj));
      done();
    };
    const isOm = kind === 'observer' || kind === 'reflector';
    if (isOm && B.observerMaxChars && raw.length > B.observerMaxChars) return json(400, SGLANG_TOO_LONG);
    if (isOm && B.observer500) return json(500, { error: { message: 'spike: observer failed', type: 'server_error' } });
    if (kind === 'main' && B.mainFail400Once) {
      B.mainFail400Once = false;
      return json(400, SGLANG_TOO_LONG);
    }
    if (isOm && B.observerDelayMs) {
      let closed = false;
      req.on('close', () => (closed = true));
      res.on('close', () => (closed = true));
      for (let w = 0; w < B.observerDelayMs && !closed; w += 100) await new Promise((r) => setTimeout(r, 100));
      if (closed) {
        row.status = 'client-aborted';
        done();
        return;
      }
    }
    const text = isOm ? OBS : kind === 'main' ? '好的，你 12/17 去台中，住綠光旅店。' : '出差';
    row.status = 200;
    if (!body.stream) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'x', object: 'chat.completion', model: body.model, choices: [{ index: 0, message: { role: 'assistant', content: text }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
    } else {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const send = (delta: unknown, finish: string | null) =>
        res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`);
      send({ role: 'assistant', content: text }, null);
      send({}, 'stop');
      res.end('data: [DONE]\n\n');
    }
    done();
  });
  return new Promise<void>((ok) =>
    server.listen(0, '127.0.0.1', () => {
      base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
      ok();
    }),
  );
}

// Mastra 給 App 的 data-om-* chunk（看標記）
const marks: Record<string, string[]> = {};
const origPush = Translator.prototype.push;
vi.spyOn(Translator.prototype, 'push').mockImplementation(function (this: Translator, c) {
  if (String(c.type).startsWith('data-om') && c.type !== 'data-om-status') {
    const d = ((c as { data?: Record<string, unknown> }).data ?? {}) as Record<string, unknown>;
    (marks[tag] ??= []).push(`${c.type}${d.operationType ? '(' + d.operationType + ')' : ''}${d.retrying ? '[retrying]' : ''}${d.durationMs !== undefined ? ' ' + d.durationMs + 'ms' : ''}${d.error ? ' ' + String(d.error).slice(0, 80) : ''}`);
  }
  return origPush.call(this, c);
});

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

async function waitIdle(ms = 1_500) {
  for (let i = 0; i < 1200; i++) {
    await new Promise((r) => setTimeout(r, 100));
    if (inFlight === 0 && Date.now() - lastDone > ms) return;
  }
}

const custom = (): LlmConfig => ({ kind: 'openai-compatible', providerName: 'spike', model: 'fake', url: base + '/v1', apiKey: 'sk-custom', vision: false, reasoning: false });

interface Ctx {
  svc: MastraService;
  dataDir: string;
  threadId: string;
}
async function setup(cfg: unknown, turns: number): Promise<Ctx> {
  om.cfg = cfg;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike52e-'));
  const svc = new MastraService({ dataDir });
  const threadId = crypto.randomUUID();
  await seed(svc, threadId, turns);
  return { svc, dataDir, threadId };
}
async function ask(c: Ctx, text = '我出差住哪？', stopAfterMs?: number) {
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: c.svc.runner,
    resumer: c.svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const t0 = Date.now();
  const r = queue.send({ threadId: c.threadId, text, resourceId: PROFILE, llm: custom(), maxSteps: 5, nickname: '測試者', assistantName: '', folders: [], appDataDir: c.dataDir } as AgentChatSendArgs);
  let stoppedAt = 0;
  for (let i = 0; i < 6000 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++) {
    await new Promise((x) => setTimeout(x, 50));
    if (stopAfterMs && !stoppedAt && Date.now() - t0 > stopAfterMs) {
      queue.stop(r.runId);
      stoppedAt = Date.now();
    }
  }
  const finishedAt = Date.now();
  await waitIdle();
  const mine = events.filter((e) => e.runId === r.runId);
  let answer = '';
  for (const e of mine) if (e.type === 'text') answer += e.text;
  const db = createClient({ url: 'file:' + path.join(c.dataDir, 'assistant.db').split(path.sep).join('/') });
  const rec = (await db.execute('select activeObservations, observationTokenCount, generationCount from mastra_observational_memory')).rows[0];
  const stored = (await db.execute({ sql: 'select role, content from mastra_messages where thread_id = ? order by createdAt desc limit 2', args: [c.threadId] })).rows.map((x) => ({
    role: x.role,
    parts: (JSON.parse(String(x.content)).parts ?? []).map((p: { type: string }) => p.type),
  }));
  db.close();
  const thread = await c.svc.getThread(c.threadId, PROFILE);
  return {
    秒: +((finishedAt - t0) / 1000).toFixed(1),
    ...(stoppedAt ? { 按停止後幾秒結束: +((finishedAt - stoppedAt) / 1000).toFixed(1) } : {}),
    結束: (mine.find((e) => e.type === 'finish') as { reason?: string } | undefined)?.reason,
    錯誤: mine.filter((e) => e.type === 'error').map((e) => (e as { message?: string }).message),
    回答: answer,
    有筆記: !!rec?.activeObservations,
    反思次數: rec?.generationCount ?? null,
    資料庫最後兩則: stored,
    畫面最後一則: JSON.stringify(thread.at(-1)).slice(0, 300),
  };
}

const out: Record<string, unknown> = {};
beforeAll(startServer);
afterAll(() => {
  server?.close();
  fs.writeFileSync(`${DIR}/out-edge.json`, JSON.stringify({ ...out, 標記: marks, 請求: reqs }, null, 2));
});
const reset = () => Object.assign(B, { observerMaxChars: 0, observer500: false, observerDelayMs: 0, mainFail400Once: false });
const MAIN = { observation: { messageTokens: 2_000, failurePolicy: 'continue' as const, continuationHints: false } };

describe('技術驗證 52 第四輪', () => {
  it('E8 App 的模型物件', () => {
    out.E8 = Object.fromEntries(
      (['anthropic', 'openai', 'deepseek', 'openai-compatible'] as const).map((k) => {
        const m = createModel({ kind: k as never, providerName: k, model: 'm1', apiKey: 'x', url: 'http://x/v1', vision: false, reasoning: false }) as unknown as Record<string, unknown>;
        return [k, { provider: m.provider, modelId: m.modelId, id: m.id, specificationVersion: m.specificationVersion }];
      }),
    );
    console.log('E8', out.E8);
  });
  it('E1 整理的請求太長', async () => {
    tag = 'E1';
    reset();
    B.observerMaxChars = 20_000;
    const c = await setup(MAIN, 20);
    out.E1 = { 第一題: await ask(c), 第二題: await ask(c, '那訂房代號呢？') };
  });
  it('E2 整理一直失敗、預設重試', async () => {
    tag = 'E2';
    reset();
    B.observer500 = true;
    const c = await setup(MAIN, 10);
    out.E2 = await ask(c);
  });
  it('E3 整理到一半按停止', async () => {
    tag = 'E3';
    reset();
    B.observerDelayMs = 15_000;
    const c = await setup(MAIN, 10);
    out.E3 = await ask(c, '我出差住哪？', 2_000);
  });
  it('E4 伺服器回太長、自動整理後重送', async () => {
    tag = 'E4';
    reset();
    B.mainFail400Once = true;
    const c = await setup({ observation: { failurePolicy: 'continue', continuationHints: false } }, 10);
    out.E4 = await ask(c);
  });
  it('E5 反思', async () => {
    tag = 'E5';
    reset();
    const c = await setup(
      { observation: { messageTokens: 2_000, failurePolicy: 'continue', continuationHints: false, bufferTokens: false }, reflection: { observationTokens: 20, failurePolicy: 'continue', continuationHints: false } },
      10,
    );
    out.E5 = { 第一題: await ask(c), 第二題: await ask(c, '那訂房代號呢？') };
  });
  it('E6 每次請求帶的門檻', async () => {
    tag = 'E6';
    reset();
    const c = await setup({ observation: { messageTokens: 200_000, failurePolicy: 'continue' } }, 10);
    om.perRequest = { observation: { messageTokens: 2_000 } };
    out.E6 = await ask(c);
    om.perRequest = undefined;
  });
  it('E7 每次請求關掉、再打開', async () => {
    tag = 'E7';
    reset();
    const c = await setup(MAIN, 10);
    om.perRequest = false;
    const off = await ask(c);
    const offReqs = reqs.filter((r) => r.tag === 'E7').map((r) => r.kind);
    om.perRequest = undefined;
    tag = 'E7b';
    const on = await ask(c, '那訂房代號呢？');
    out.E7 = { 關掉: off, 關掉時的請求: offReqs, 再打開: on };
  });
});
