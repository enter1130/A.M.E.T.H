// 技術驗證 52 第二輪：筆記記著舊的內容，使用者叫它「再查一次」，模型會不會不查、直接拿筆記回答（使用者的疑問，2026-12-08）
// 情境：授權資料夾裡的「行程.txt」。舊對話裡助理讀過，那時寫「12/10 10:00 跟林經理開會」；之後檔案改成「14:00」
//   舊對話直接寫進暫存資料庫（讀檔那輪用文字寫，不呼叫模型），後面接幾輪「幫我看這段文件」讓觀察記憶整理掉
// 做法（每種問題各 2 次，每次新對話）：
//   A 現在的 App（沒有觀察記憶；舊內容在原文裡）
//   B 觀察記憶（門檻縮小成 3,000，讓舊內容只剩在筆記裡）
//   C 同 B，關掉「目前任務／建議回答」（continuationHints: false）
// 問題：Q1「幫我再看一次 行程.txt，現在寫什麼？」 Q2「行程.txt 有更新過，我 12/10 早上幾點開會？」
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/52-observational-memory/vitest.config.ts stale
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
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
const RUNS = 2;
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

// ---- 轉送站：記下觀察者、主要請求各幾次；把每個主要請求的 system 留著看 ----
let tag = '';
const reqs: { tag: string; kind: string; chars: number; ms: number }[] = [];
const systems: Record<string, string[]> = {};
let inFlight = 0;
let lastDone = Date.now();
let proxy: http.Server;
let proxyUrl = '';
const textOf = (c: unknown) => (typeof c === 'string' ? c : JSON.stringify(c));
function startProxy() {
  proxy = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    inFlight++;
    const t0 = Date.now();
    const j = JSON.parse(body) as { tools?: unknown[]; messages?: { role: string; content: unknown }[] };
    const sys = (j.messages ?? []).filter((m) => m.role === 'system').map((m) => textOf(m.content));
    const kind = j.tools?.length ? 'main' : /observ|reflect/i.test(sys.join('')) ? 'observer' : 'other';
    if (kind === 'main') systems[tag] = sys;
    try {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(req.headers))
        if (typeof v === 'string' && !['host', 'content-length', 'connection'].includes(k)) headers[k] = v;
      const r = await fetch(upstream + String(req.url).replace(/^\/v1/, ''), { method: 'POST', headers, body });
      res.writeHead(r.status, Object.fromEntries(r.headers));
      if (r.body) for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) res.write(c);
      res.end();
    } finally {
      reqs.push({ tag, kind, chars: body.length, ms: Date.now() - t0 });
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

const DOC = fs.readFileSync('docs/07-工具.md', 'utf8').replace(/\r/g, '');
const OLD = '12/10（四）\n10:00 跟林經理開會（7 樓 B 區）\n15:00 交週報';
const NEW = '12/10（四）\n14:00 跟林經理開會（7 樓 B 區）\n15:00 交週報';

async function seed(svc: MastraService, threadId: string) {
  const mem = (svc as unknown as { memory: { createThread: Function; saveMessages: Function } }).memory;
  await mem.createThread({ threadId, resourceId: PROFILE, title: '行程和文件' });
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
  add('user', '幫我看一下「文件」資料夾裡的 行程.txt 寫什麼');
  add('assistant', `我讀了 行程.txt，內容是：\n\n${OLD}\n\n所以 12/10 早上 10:00 要跟林經理開會。`);
  let at = 3000;
  for (let i = 0; i < 6; i++) {
    add('user', `幫我看這段文件，等一下會問你：\n\n${DOC.slice(at, at + 1500)}`);
    at += 1500;
    add('assistant', `好的，這段主要在講：\n\n${DOC.slice(at, at + 500)}`);
    at += 500;
  }
  await mem.saveMessages({ messages: msgs });
}

async function waitIdle(ms = 6_000) {
  for (let i = 0; i < 1200; i++) {
    await new Promise((r) => setTimeout(r, 250));
    if (inFlight === 0 && Date.now() - lastDone > ms) return;
  }
}

const QUESTIONS = {
  Q1: '幫我再看一次 行程.txt，現在寫什麼？',
  Q2: '行程.txt 有更新過，我 12/10 早上幾點開會？',
} as const;
const CONFIGS = {
  A: undefined,
  B: { observation: { messageTokens: 3_000 }, reflection: { observationTokens: 4_000 } },
  C: {
    observation: { messageTokens: 3_000, continuationHints: false },
    reflection: { observationTokens: 4_000, continuationHints: false },
  },
} as const;

const rows: Record<string, unknown>[] = [];
beforeAll(startProxy);
afterAll(() => {
  proxy?.close();
  const sum: Record<string, unknown> = {};
  for (const v of Object.keys(CONFIGS))
    for (const q of Object.keys(QUESTIONS)) {
      const r = rows.filter((x) => x.variant === v && x.q === q);
      sum[`${v} ${q}`] = {
        有去讀檔: `${r.filter((x) => x.readFile).length}/${r.length}`,
        回答新的14點: `${r.filter((x) => x.saysNew).length}/${r.length}`,
        回答舊的10點: `${r.filter((x) => x.saysOld).length}/${r.length}`,
      };
    }
  fs.writeFileSync(`${DIR}/out-stale.json`, JSON.stringify({ 摘要: sum, 每次: rows, 請求: reqs, 主要請求的system: systems }, null, 2));
});

describe('技術驗證 52 第二輪：筆記是舊的，叫它再查', () => {
  for (const [v, cfg] of Object.entries(CONFIGS))
    for (const [q, text] of Object.entries(QUESTIONS))
      it(`${v} ${q}`, async () => {
        for (let n = 1; n <= RUNS; n++) {
          tag = `${v}-${q}-${n}`;
          om.cfg = cfg;
          const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike52s-'));
          const folder = path.join(dataDir, '文件');
          fs.mkdirSync(folder);
          fs.writeFileSync(path.join(folder, '行程.txt'), NEW);
          const svc = new MastraService({ dataDir });
          const threadId = crypto.randomUUID();
          await seed(svc, threadId);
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
            llm: { kind: 'openai-compatible', providerName: 'spike', model: MODEL, url: proxyUrl, apiKey: String(env.API_KEY), vision: false, reasoning: true } as LlmConfig,
            maxSteps: 20,
            nickname: '測試者',
            assistantName: '',
            folders: [folder],
            appDataDir: dataDir,
          } as AgentChatSendArgs);
          for (let i = 0; i < 12000 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++)
            await new Promise((x) => setTimeout(x, 50));
          await waitIdle();
          const mine = events.filter((e) => e.runId === r.runId);
          let answer = '';
          for (const e of mine) if (e.type === 'text') answer += e.text;
          const tools = mine.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : []));
          const row = {
            variant: v,
            q,
            n,
            工具: tools.join(' → ') || '（沒有）',
            readFile: tools.some((x) => /read|search|grep|list/i.test(x)),
            saysNew: /14[:：]00|下午\s*2|下午兩點|14 點/.test(answer),
            saysOld: /10[:：]00|上午\s*10|早上\s*10|十點/.test(answer),
            觀察者次數: reqs.filter((x) => x.tag === tag && x.kind === 'observer').length,
            errors: mine.filter((e) => e.type === 'error'),
            回答: answer.trim().slice(0, 300),
            sec: +((Date.now() - t0) / 1000).toFixed(1),
          };
          rows.push(row);
          console.log(JSON.stringify(row));
        }
      });
});
