// 技術驗證 76：整理長對話只留「停下來整理」（bufferTokens: false），門檻跟著模型的上下文長度（上下文 × 0.4）
// 技術驗證 52 E6：每次請求帶的 messageTokens 不生效 → 改用 Mastra 原生的「Agent 的 memory 是函式」，每個門檻一個 Memory，每次回答選一個
// App 的程式不改：測試裡把 Agent 的 memory 換成函式（照門檻建同一個類別、同樣的設定，只改 observationalMemory）
// F1 門檻小（2,000）：只有 observation-start/end、沒有 buffering / activation；整理的請求在回答的請求之前（要等）；有筆記
// F2 門檻大（200,000）：沒有整理的請求、沒有筆記
// F3 同一個對話先用大門檻、再用小門檻：第二次才整理（換模型時門檻跟著換）
// F4 伺服器回「太長」一次（沒到門檻）：關掉背景整理後，自動整理再重送還能不能用、送出哪些標記
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/76-om-sync-threshold/vitest.config.ts
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { Translator } from '../../packages/core/src/translate.js';

const om = vi.hoisted(() => ({ threshold: 2_000, opts: new WeakMap<object, unknown>() }));
// 記下每個 Memory 建立時的設定（測試裡照門檻再建一份）
vi.mock('@mastra/memory', async (orig) => {
  const m = (await orig()) as typeof import('@mastra/memory');
  class Memory extends m.Memory {
    constructor(o: ConstructorParameters<typeof m.Memory>[0]) {
      super(o);
      om.opts.set(this, o);
    }
  }
  return { ...m, Memory };
});
// Agent 的 memory 換成函式：每個門檻一個 Memory（bufferTokens: false），每次回答照 om.threshold 選
vi.mock('@mastra/core/agent', async (orig) => {
  const m = (await orig()) as typeof import('@mastra/core/agent');
  class Agent extends m.Agent {
    constructor(o: ConstructorParameters<typeof m.Agent>[0]) {
      const base = o.memory as object | undefined;
      if (base && typeof base !== 'function') {
        const C = base.constructor as new (x: unknown) => object;
        const bo = om.opts.get(base) as { options?: { observationalMemory?: { observation?: object } } };
        const byThreshold = new Map<number, object>();
        const pick = (t: number) => {
          let mem = byThreshold.get(t);
          if (!mem) {
            const omCfg = bo.options!.observationalMemory!;
            mem = new C({
              ...bo,
              options: { ...bo.options, observationalMemory: { ...omCfg, observation: { ...omCfg.observation, messageTokens: t, bufferTokens: false } } },
            });
            byThreshold.set(t, mem);
          }
          return mem;
        };
        o = { ...o, memory: (() => pick(om.threshold)) as never };
      }
      super(o);
    }
  }
  return { ...m, Agent };
});

const DIR = 'spikes/76-om-sync-threshold';
const PROFILE = 'work';

// ---- 假伺服器（技術驗證 52 的寫法） ----
const B = { mainFail400Once: false };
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
const OBS = '<observations>\nDate: Dec 11, 2026\n* 🔴 (10:00) User is going to Taichung on Dec 17, staying at 綠光旅店.\n</observations>';
function startServer() {
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const raw = Buffer.concat(chunks).toString('utf8');
    const body = raw ? (JSON.parse(raw) as { stream?: boolean; model?: string; messages?: { role: string; content: unknown }[] }) : {};
    const sys = (body.messages ?? []).filter((m) => m.role === 'system').map((m) => JSON.stringify(m.content)).join('');
    const kind = /observation reflections/.test(sys) ? 'reflector' : /memory consciousness/.test(sys) ? 'observer' : /個人助理/.test(sys) ? 'main' : 'other';
    inFlight++;
    const row: Record<string, unknown> = { tag, kind, chars: raw.length };
    reqs.push(row);
    const done = () => {
      inFlight--;
      lastDone = Date.now();
    };
    if (kind === 'main' && B.mainFail400Once) {
      B.mainFail400Once = false;
      row.status = 400;
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify(SGLANG_TOO_LONG));
      return done();
    }
    const isOm = kind === 'observer' || kind === 'reflector';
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

const marks: Record<string, string[]> = {};
const origPush = Translator.prototype.push;
vi.spyOn(Translator.prototype, 'push').mockImplementation(function (this: Translator, c) {
  if (String(c.type).startsWith('data-om') && c.type !== 'data-om-status') {
    const d = ((c as { data?: Record<string, unknown> }).data ?? {}) as Record<string, unknown>;
    (marks[tag] ??= []).push(`${c.type}${d.operationType ? '(' + d.operationType + ')' : ''}${d.retrying ? '[retrying]' : ''}`);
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
  for (let i = 0; i < 600; i++) {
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
async function setup(turns: number): Promise<Ctx> {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike76-'));
  const svc = new MastraService({ dataDir });
  const threadId = crypto.randomUUID();
  await seed(svc, threadId, turns);
  return { svc, dataDir, threadId };
}
async function ask(c: Ctx, text = '我出差住哪？') {
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: c.svc.runner,
    resumer: c.svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const before = reqs.length;
  const r = queue.send({ threadId: c.threadId, text, resourceId: PROFILE, llm: custom(), maxSteps: 5, nickname: '測試者', assistantName: '', folders: [], appDataDir: c.dataDir } as AgentChatSendArgs);
  for (let i = 0; i < 3000 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++) await new Promise((x) => setTimeout(x, 50));
  await waitIdle();
  const mine = events.filter((e) => e.runId === r.runId);
  let answer = '';
  for (const e of mine) if (e.type === 'text') answer += e.text;
  const db = createClient({ url: 'file:' + path.join(c.dataDir, 'assistant.db').split(path.sep).join('/') });
  const rec = (await db.execute('select activeObservations, bufferedObservationChunks from mastra_observational_memory')).rows[0];
  db.close();
  return {
    結束: (mine.find((e) => e.type === 'finish') as { reason?: string } | undefined)?.reason,
    錯誤: mine.filter((e) => e.type === 'error').map((e) => (e as { message?: string }).message),
    回答: answer,
    請求順序: reqs.slice(before).map((x) => `${x.kind}${x.status === 400 ? '(400)' : ''}`),
    有筆記: !!rec?.activeObservations,
    背景整理的暫存: rec?.bufferedObservationChunks ? String(rec.bufferedObservationChunks).slice(0, 80) : null,
    事件: mine.filter((e) => e.type === 'organize').map((e) => (e as { phase?: string }).phase),
  };
}

const out: Record<string, unknown> = {};
beforeAll(startServer);
afterAll(() => {
  server?.close();
  fs.writeFileSync(`${DIR}/out.json`, JSON.stringify({ ...out, 標記: marks }, null, 2));
});

describe('技術驗證 76', () => {
  it('F1 門檻小：只有停下來整理', async () => {
    tag = 'F1';
    om.threshold = 2_000;
    const c = await setup(10);
    out.F1 = { 第一題: await ask(c), 第二題: await ask(c, '那訂房代號呢？') };
  });
  it('F2 門檻大：不整理', async () => {
    tag = 'F2';
    om.threshold = 200_000;
    const c = await setup(10);
    out.F2 = await ask(c);
  });
  it('F3 同一個對話先大門檻、再小門檻', async () => {
    tag = 'F3';
    const c = await setup(10);
    om.threshold = 200_000;
    const big = await ask(c);
    tag = 'F3b';
    om.threshold = 2_000;
    out.F3 = { 大門檻: big, 換成小門檻: await ask(c, '那訂房代號呢？') };
  });
  it('F4 伺服器回太長一次', async () => {
    tag = 'F4';
    om.threshold = 200_000;
    B.mainFail400Once = true;
    const c = await setup(10);
    out.F4 = await ask(c);
    B.mainFail400Once = false;
  });
});
