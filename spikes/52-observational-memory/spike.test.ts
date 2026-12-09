// 技術驗證 52：Mastra 原生的「觀察記憶」（Observational Memory，@mastra/memory 1.41.3）放進 App 的流程會怎樣
// 起因：使用者問「內容太長」的錯誤要不要做壓縮；Mastra 官方不提供壓縮，推薦觀察記憶（2026-12-08）
// 跟 App 一樣：ChatQueue＋MastraService（指示、現在時間、長期記憶、savePerStep、messageHistory.maxTokens 都照 App）；
//   觀察記憶在測試裡打開（mock @mastra/memory 的 Memory，建構時多帶 observationalMemory），App 程式不改
// 為了流量小：舊對話直接寫進暫存資料庫（不呼叫模型），只送 1～2 題真的問題；門檻調小
//   對話：前兩輪有出差和預算的資料、第 6 輪改了出發日期，其他是「幫我看這段文件」（docs/07 的內容）
// 做法：
//   A 現在的 App：上下文長度填 32,768（對話紀錄預算 16,384），問最前面講過的事
//   B 觀察記憶（門檻縮小：訊息 8,000、筆記 4,000）＋同樣的預算；問同一題，再問一題看請求的開頭有沒有變
//   C 觀察記憶預設值＋沒填上下文長度；轉送站把第一個主要請求回 400（SGLang 的「太長」原文），看會不會自動整理後重送
//   另外不連線：Mastra 的 classifyProviderError 和 App 的 classifyError 判斷 SGLang 的「太長」原文
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/52-observational-memory/vitest.config.ts
//   寫到 out.json；2026-12-08 分兩次跑（-t "A 現在"、-t "觀察記憶"），改名成 out-A.json、out-BC.json
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createClient } from '@libsql/client';
import { classifyProviderError } from '@mastra/core/error';
import { APICallError } from 'ai';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { classifyError } from '../../packages/core/src/errors.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { Translator } from '../../packages/core/src/translate.js';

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
// 自動選模型時有這把 Key 會改用 Google：拿掉，確定所有請求都走轉送站
delete process.env.GOOGLE_GENERATIVE_AI_API_KEY;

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

// SGLang 太長的原文（python/sglang/srt/managers/utils.py get_input_length_error；serving_base.py 用 400 回）
const SGLANG_TOO_LONG = {
  object: 'error',
  message:
    "Input length (140000 tokens) exceeds the maximum allowed length (131066 tokens). This model's maximum context length is 131066 tokens on this server. Use a shorter input or enable --allow-auto-truncate.",
  type: 'BadRequest',
  param: null,
  code: 400,
};

// ---- 轉送站：記下每個請求是誰發的、多大、用了多少 token ----
interface Req {
  variant: string;
  kind: 'main' | 'observer' | 'reflector' | 'other';
  status: number;
  chars: number;
  messages: number;
  systemHead: string;
  promptTokens?: number;
  completionTokens?: number;
  ms: number;
  injected?: boolean;
}
const reqs: Req[] = [];
const mainBodies: { variant: string; messages: { role: string; content: unknown }[] }[] = [];
let variant = '';
let injectOverflow = false;
let inFlight = 0;
let lastDone = Date.now();
let proxy: http.Server;
let proxyUrl = '';
const textOf = (c: unknown) => (typeof c === 'string' ? c : JSON.stringify(c));

function kindOf(j: { tools?: { function?: { name?: string } }[]; messages?: { role: string; content: unknown }[] }) {
  const names = (j.tools ?? []).map((t) => t.function?.name ?? '');
  if (names.some((n) => n === 'updateWorkingMemory' || n.startsWith('mastra_workspace') || n.includes('read_file')))
    return 'main' as const;
  const sys = textOf(j.messages?.find((m) => m.role === 'system')?.content ?? '');
  if (/reflect/i.test(sys)) return 'reflector' as const;
  if (/observ/i.test(sys)) return 'observer' as const;
  return names.length ? ('main' as const) : ('other' as const);
}

function startProxy() {
  proxy = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    if (req.method !== 'POST' || !body) {
      res.writeHead(404).end();
      return;
    }
    inFlight++;
    const t0 = Date.now();
    const j = JSON.parse(body) as Parameters<typeof kindOf>[0];
    const kind = kindOf(j);
    const row: Req = {
      variant,
      kind,
      status: 0,
      chars: body.length,
      messages: j.messages?.length ?? 0,
      systemHead: textOf(j.messages?.find((m) => m.role === 'system')?.content ?? '').slice(0, 120),
      ms: 0,
    };
    if (kind === 'main') mainBodies.push({ variant, messages: j.messages ?? [] });
    try {
      if (kind === 'main' && injectOverflow) {
        injectOverflow = false;
        row.injected = true;
        row.status = 400;
        res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify(SGLANG_TOO_LONG));
        return;
      }
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers))
        if (typeof v === 'string' && !['host', 'content-length', 'connection'].includes(k)) headers[k] = v;
      const r = await fetch(upstream + String(req.url).replace(/^\/v1/, ''), { method: 'POST', headers, body });
      row.status = r.status;
      res.writeHead(r.status, Object.fromEntries(r.headers));
      let all = '';
      if (r.body)
        for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) {
          all += Buffer.from(c).toString('utf8');
          res.write(c);
        }
      res.end();
      const p = [...all.matchAll(/"prompt_tokens":(\d+)/g)].at(-1);
      const o = [...all.matchAll(/"completion_tokens":(\d+)/g)].at(-1);
      if (p) row.promptTokens = Number(p[1]);
      if (o) row.completionTokens = Number(o[1]);
    } finally {
      row.ms = Date.now() - t0;
      reqs.push(row);
      console.log('請求', JSON.stringify(row));
      inFlight--;
      lastDone = Date.now();
    }
  });
  return new Promise<void>((ok) =>
    proxy.listen(0, '127.0.0.1', () => {
      proxyUrl = `http://127.0.0.1:${(proxy.address() as { port: number }).port}/v1`;
      ok();
    }),
  );
}

// 其他對外連線（不是轉送站、也不是轉送站自己連上游）都記下來
const strayUrls: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!u.startsWith(proxyUrl.replace(/\/v1$/, '')) && !u.startsWith(upstream)) strayUrls.push(u);
  return realFetch(input as never, init);
}) as typeof fetch;

// 記 Mastra 給 App 的 chunk 種類（看觀察記憶有沒有多出 App 不認得的）
const chunkTypes: Record<string, Record<string, number>> = {};
const origPush = Translator.prototype.push;
vi.spyOn(Translator.prototype, 'push').mockImplementation(function (this: Translator, c) {
  const v = (chunkTypes[variant] ??= {});
  v[c.type] = (v[c.type] ?? 0) + 1;
  return origPush.call(this, c);
});

// ---- 舊對話 ----
const DOC = fs.readFileSync('docs/07-工具.md', 'utf8').replace(/\r/g, '');
const FACTS = ['12/17', '綠光旅店', 'GX-4471', '38', '林經理'];
const QUESTION = '我出差是哪天出發、住哪間飯店、訂房代號是什麼？專案預算上限多少、超過要找誰簽？';
async function seed(svc: MastraService, threadId: string) {
  const mem = (svc as unknown as { memory: { createThread: Function; saveMessages: Function } }).memory;
  await mem.createThread({ threadId, resourceId: PROFILE, title: '出差和文件整理' });
  const msgs: unknown[] = [];
  let t = Date.now() - 6 * 3600_000;
  const add = (role: 'user' | 'assistant', text: string) =>
    msgs.push({
      id: crypto.randomUUID(),
      role,
      createdAt: new Date((t += 5 * 60_000)),
      threadId,
      resourceId: PROFILE,
      content: { format: 2, parts: [{ type: 'text', text }] },
    });
  add('user', '我下週三（12/16）要去台中出差，住「綠光旅店」，訂房代號 GX-4471，先幫我記著。');
  add('assistant', '好的，記下了：12/16（三）台中出差，住綠光旅店，訂房代號 GX-4471。');
  add('user', '另外我們專案的預算上限是 38 萬，超過要找林經理簽。');
  add('assistant', '了解，專案預算上限 38 萬元，超過需要林經理簽核。');
  let at = 3000;
  for (let i = 0; i < 10; i++) {
    if (i === 3) {
      add('user', '對了，出差改成 12/17（四）出發，飯店不變。');
      add('assistant', '好的，出差改成 12/17（四）出發，一樣住綠光旅店。');
    }
    add('user', `幫我看這段文件，等一下會問你：\n\n${DOC.slice(at, at + 2200)}`);
    at += 2200;
    add('assistant', `好的，這段主要在講：\n\n${DOC.slice(at, at + 700)}`);
    at += 700;
  }
  await mem.saveMessages({ messages: msgs });
  return msgs.length;
}

const llm = (contextTokens?: number): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: MODEL,
  url: proxyUrl,
  apiKey: String(env.API_KEY),
  vision: false,
  reasoning: true,
  ...(contextTokens ? { contextTokens } : {}),
});

async function waitIdle(ms = 8_000) {
  for (let i = 0; i < 1200; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (inFlight === 0 && Date.now() - lastDone > ms) return;
  }
}

async function ask(svc: MastraService, threadId: string, text: string, contextTokens?: number) {
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const t0 = Date.now();
  const r = queue.send({
    threadId,
    text,
    resourceId: PROFILE,
    llm: llm(contextTokens),
    maxSteps: 20,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: dataDirOf.get(svc)!,
  } as AgentChatSendArgs);
  for (let i = 0; i < 12000 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++)
    await new Promise((x) => setTimeout(x, 50));
  const mine = events.filter((e) => e.runId === r.runId);
  let answer = '';
  for (const e of mine) if (e.type === 'text') answer += e.text;
  const types: Record<string, number> = {};
  for (const e of mine) types[e.type] = (types[e.type] ?? 0) + 1;
  return {
    sec: +((Date.now() - t0) / 1000).toFixed(1),
    finish: mine.find((e) => e.type === 'finish'),
    errors: mine.filter((e) => e.type === 'error'),
    eventTypes: types,
    answer: answer.trim(),
    factsFound: FACTS.filter((f) => answer.includes(f)),
  };
}

const dataDirOf = new Map<MastraService, string>();
async function newService(cfg: unknown) {
  om.cfg = cfg;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike52-'));
  const svc = new MastraService({ dataDir });
  dataDirOf.set(svc, dataDir);
  return svc;
}

async function inspect(svc: MastraService, threadId: string) {
  const db = createClient({ url: 'file:' + path.join(dataDirOf.get(svc)!, 'assistant.db').replace(/\\/g, '/') });
  const tables = (await db.execute("select name from sqlite_master where type='table'")).rows.map((r) => String(r.name));
  const omRows = tables.includes('mastra_observational_memory')
    ? (await db.execute('select * from mastra_observational_memory')).rows
    : [];
  db.close();
  const thread = await svc.getThread(threadId, PROFILE);
  return {
    觀察記憶的資料: omRows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'string' && v.length > 6000 ? v.slice(0, 6000) + '…' : v]))),
    畫面讀到的訊息數: thread.length,
    畫面讀到的角色: thread.map((m) => m.role).join(','),
    畫面讀到的最後一則: JSON.stringify(thread.at(-1)).slice(0, 600),
  };
}

/** 兩個請求的訊息從第幾則開始不一樣（看開頭穩不穩，afd7968） */
function firstDiff(a: { role: string; content: unknown }[], b: { role: string; content: unknown }[]) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) return i;
  return Math.min(a.length, b.length);
}

const out: Record<string, unknown> = {};
beforeAll(startProxy);
afterAll(() => {
  proxy?.close();
  out.所有請求 = reqs;
  out.其他對外連線 = strayUrls;
  out.chunk種類 = chunkTypes;
  fs.writeFileSync(`${DIR}/out.json`, JSON.stringify(out, null, 2));
});

describe('技術驗證 52', () => {
  it('不連線：SGLang 的「太長」原文怎麼判斷', () => {
    const err = new APICallError({
      message: 'Bad Request',
      url: 'http://x/v1/chat/completions',
      requestBodyValues: {},
      statusCode: 400,
      responseBody: JSON.stringify(SGLANG_TOO_LONG),
    });
    out.判斷 = { Mastra: classifyProviderError(err), App: classifyError(err).category };
    console.log('判斷', out.判斷);
    expect(out.判斷).toBeTruthy();
  });

  it('A 現在的 App（上下文長度 32,768）', async () => {
    variant = 'A';
    const svc = await newService(undefined);
    const threadId = crypto.randomUUID();
    const n = await seed(svc, threadId);
    const q1 = await ask(svc, threadId, QUESTION, 32_768);
    await waitIdle(3_000);
    out.A = { 舊訊息數: n, 第一題: q1, ...(await inspect(svc, threadId)) };
    console.log('A', JSON.stringify(q1));
  });

  it('B 觀察記憶（門檻縮小）＋同樣的預算', async () => {
    variant = 'B';
    const svc = await newService({ observation: { messageTokens: 8_000 }, reflection: { observationTokens: 4_000 } });
    const threadId = crypto.randomUUID();
    const n = await seed(svc, threadId);
    const q1 = await ask(svc, threadId, QUESTION, 32_768);
    await waitIdle();
    const after1 = await inspect(svc, threadId);
    variant = 'B2';
    const q2 = await ask(svc, threadId, '謝謝。用一句話說剛剛那些文件在講什麼？', 32_768);
    await waitIdle();
    const mains = mainBodies.filter((m) => m.variant === 'B' || m.variant === 'B2');
    out.B = {
      舊訊息數: n,
      第一題: q1,
      第一題後: after1,
      第二題: q2,
      第二題後: await inspect(svc, threadId),
      主要請求: mains.map((m) => ({
        variant: m.variant,
        訊息數: m.messages.length,
        system數: m.messages.filter((x) => x.role === 'system').length,
        含觀察: m.messages.some((x) => /observ/i.test(textOf(x.content))),
      })),
      最後兩個主要請求從第幾則開始不同: mains.length >= 2 ? firstDiff(mains.at(-2)!.messages, mains.at(-1)!.messages) : null,
      最後一個主要請求的system開頭: mains.at(-1)?.messages.filter((x) => x.role === 'system').map((x) => textOf(x.content).slice(0, 1500)),
    };
  });

  it('C 觀察記憶預設值、沒填上下文長度：伺服器回「太長」', async () => {
    variant = 'C';
    const svc = await newService(true);
    const threadId = crypto.randomUUID();
    const n = await seed(svc, threadId);
    injectOverflow = true;
    const q1 = await ask(svc, threadId, QUESTION);
    await waitIdle();
    out.C = { 舊訊息數: n, 第一題: q1, ...(await inspect(svc, threadId)) };
  });
});
