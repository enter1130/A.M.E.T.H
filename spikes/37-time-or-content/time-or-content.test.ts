// 技術驗證 37：不強制，gemma 能不能看到這一輪新附的附件：T 每則訊息標時間、C App 讀好附件放進訊息（2026-12-07）
// 起因：技術驗證 35（gemma 不讀新圖片，沿用上一輪的數字）、36（強制讀檔只讀到其中一個；使用者決定不用強制，經驗：很多工具會壞掉）
// 測（App 實際的流程：MastraService、ChatQueue、createModel 的整理、/附件；公司的 gemma；每種做法 2 次）：
//   第 1 輪：假的 MCP 截圖工具回傳數字圖片 48260
//   第 2 輪：附圖片 73915＋文字檔（代號 KITE-9），問數字和代號
//   看：回答對不對、有沒有自己去讀、時間有沒有被存進對話紀錄、圖片怎麼存
// 執行：PowerShell，在專案根目錄 npx vitest run -c spikes/37-time-or-content/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createTool } from '@mastra/core/tools';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '../../packages/shared/src/index.js';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import type { McpManager } from '../../packages/core/src/mcp.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const llm: LlmConfig = {
  kind: 'openai-compatible',
  providerName: 'gemma',
  model: env.MODEL_ID!.replace(/^custom\//, ''),
  url: env.MODEL_URL,
  apiKey: env.API_KEY,
  vision: true,
  reasoning: false,
};

// 分次跑（S37_MODE=time、S37_MODE=content）：接在之前的紀錄後面
const OUT = 'spikes/37-time-or-content/out.json';
const out: Record<string, unknown> = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
afterAll(() => fs.writeFileSync(OUT, JSON.stringify(out, null, 2)));

// ---------- 數字圖片（同技術驗證 31 的 5×7 點陣） ----------
const GLYPH: Record<string, string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
};
function digitsPng(n: string): Buffer {
  const S = 16;
  const P = 2;
  const W = (n.length * 6 - 1 + P * 2) * S;
  const H = (7 + P * 2) * S;
  const raw = Buffer.concat(
    Array.from({ length: H }, (_, y) => {
      const row = Buffer.alloc(W + 1, 255);
      row[0] = 0;
      const gy = Math.floor(y / S) - P;
      if (gy >= 0 && gy < 7)
        for (let x = 0; x < W; x++) {
          const gx = Math.floor(x / S) - P;
          const ch = gx >= 0 ? n[Math.floor(gx / 6)] : undefined;
          if (ch && gx % 6 < 5 && GLYPH[ch]![gy]![gx % 6] === '1') row[x + 1] = 0;
        }
      return row;
    }),
  );
  const table = Array.from({ length: 256 }, (_, k) => {
    let c = k;
    for (let i = 0; i < 8; i++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = table[(c ^ x) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const c = Buffer.alloc(4);
    c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8;
  ihdr[9] = 0;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
const OLD = '48260';
const NEW = '73915';
const oldB64 = digitsPng(OLD).toString('base64');
const newB64 = digitsPng(NEW).toString('base64');

// ---------- 記下實際送出的請求（不改內容） ----------
interface Call {
  status?: number;
  hasOld: boolean;
  hasNew: boolean;
  /** 對話紀錄裡呼叫過的工具 */
  tools: string[];
  /** 這次請求給模型用的工具 */
  offered: string[];
  /** 最後一則使用者訊息（前 300 字） */
  lastUser: string;
  /** 請求的 tool_choice */
  toolChoice?: unknown;
  body?: string;
}
const calls: Call[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith('http')) return realFetch(input, init);
  const body = String(init?.body ?? '');
  let tools: string[] = [];
  let offered: string[] = [];
  let lastUser = '';
  let toolChoice: unknown;
  try {
    const b = JSON.parse(body) as {
      messages?: { role: string; content: unknown; tool_calls?: { function: { name: string } }[] }[];
      tools?: { function: { name: string } }[];
      tool_choice?: unknown;
    };
    toolChoice = b.tool_choice;
    tools = (b.messages ?? []).flatMap((m) => (m.tool_calls ?? []).map((t) => t.function.name));
    offered = (b.tools ?? []).map((t) => t.function.name);
    lastUser = JSON.stringify((b.messages ?? []).filter((m) => m.role === 'user').at(-1)?.content ?? '').slice(0, 300);
  } catch {
    /* 不是 JSON */
  }
  const c: Call = {
    hasOld: body.includes(oldB64),
    hasNew: body.includes(newB64),
    tools,
    offered,
    lastUser,
    ...(toolChoice !== undefined ? { toolChoice } : {}),
  };
  calls.push(c);
  const res = await realFetch(input, init);
  c.status = res.status;
  if (!res.ok) c.body = (await res.clone().text()).slice(0, 600);
  return res;
};

// ---------- App 的流程 ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's37-'));
afterAll(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* 資料庫還開著（Windows）：留給系統清 */
  }
});
const svc = new MastraService({ dataDir: dir });
/** 假的 MCP 截圖工具：回傳 MCP 原本的格式（文字＋圖片） */
svc.mcp = {
  toolsFor: () => ({
    win_Snapshot: createTool({
      id: 'win_Snapshot',
      description: '擷取目前的螢幕畫面（截圖）',
      inputSchema: z.object({}),
      execute: async () => ({
        content: [
          { type: 'text', text: '螢幕截圖' },
          { type: 'image', data: oldB64, mimeType: 'image/png' },
        ],
      }),
    }),
  }),
} as unknown as McpManager;

// ---------- 兩種做法（S37_MODE=time | content），App 還沒改：這裡從外面包 Agent.stream（只有這個技術驗證） ----------
const MODE = process.env.S37_MODE ?? 'time';
const agent = (svc as unknown as { assistant: { stream: (input: unknown, o: Record<string, unknown>) => unknown } })
  .assistant;
const realStream = agent.stream.bind(agent);

// 做法 T：每則使用者訊息前面標上送出的時間。Mastra 原生的 processLLMRequest（只改這一次送出的內容，不存，技術驗證 34）；
// 時間從 messageList（資料庫的訊息，有 createdAt）拿，照順序對上 prompt 裡的使用者訊息，文字對得上才標
type PromptMsg = { role: string; content: string | { type: string; text?: string }[] };
type DbMsg = { role: string; createdAt: Date; content: { parts?: { type: string; text?: string }[] } };
const firstText = (m: PromptMsg) =>
  typeof m.content === 'string' ? m.content : (m.content.find((p) => p.type === 'text')?.text ?? '');
const hhmmss = (d: Date) =>
  `${d.getMonth() + 1}/${d.getDate()} ${d.toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' })}`;
const stamped: { labelled: number; unmatched: number }[] = [];
const timeStamps = {
  id: 's37-time',
  processLLMRequest({ prompt, messageList }: { prompt: unknown; messageList?: { get: { all: { db: () => DbMsg[] } } } }) {
    const db = (messageList?.get.all.db() ?? []).filter((m) => m.role === 'user');
    const used = new Set<DbMsg>();
    let labelled = 0;
    let unmatched = 0;
    const next = (prompt as PromptMsg[]).map((m) => {
      if (m.role !== 'user') return m;
      const t = firstText(m);
      const hit = db.find((d) => !used.has(d) && (d.content.parts ?? []).some((p) => p.type === 'text' && p.text === t));
      if (!hit) return (unmatched++, m);
      used.add(hit);
      labelled++;
      const label = `（${hhmmss(new Date(hit.createdAt))} 送出）\n`;
      return typeof m.content === 'string'
        ? { ...m, content: label + m.content }
        : { ...m, content: [{ type: 'text', text: label }, ...m.content] };
    });
    stamped.push({ labelled, unmatched });
    return { prompt: next as never };
  },
};

// 做法 C：App 讀好這一輪的附件，跟問題一起放進使用者訊息（圖片是圖片，文字是讀出來的文字）；/附件 照樣有
// 讀的內容：跟 /附件 裡的一樣（placeAttachments 放進 fulltext/ 的），附件標記照舊
agent.stream = (input, o) => {
  if (MODE === 'time')
    return realStream(input, { ...o, inputProcessors: [...((o.inputProcessors as unknown[]) ?? []), timeStamps] });
  const files = typeof input === 'string' ? [...input.matchAll(/說明="(?:全文|圖片)在 \/附件\/([^\s（，"]+)/g)].map((m) => m[1]!) : [];
  if (!files.length) return realStream(input, o);
  const threadId = (o.memory as { thread: string }).thread;
  const readableDir = path.join(dir, 'attachments', threadId, 'fulltext');
  const parts = files.map((f) => {
    const p = path.join(readableDir, f);
    return /\.(png|jpe?g|gif|webp)$/i.test(f)
      ? { type: 'image', image: fs.readFileSync(p), mediaType: 'image/png' }
      : { type: 'text', text: `（附件 ${f} 的內容）\n${fs.readFileSync(p, 'utf8')}` };
  });
  return realStream([{ role: 'user', content: [{ type: 'text', text: input }, ...parts] }], o);
};

const events: ChatEvent[] = [];
const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
  runner: svc.runner,
  resumer: svc.resumer,
  describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
});
async function send(threadId: string, text: string, attachments?: AgentChatSendArgs['attachments']) {
  const before = calls.length;
  const r = q.send({
    text,
    threadId,
    resourceId: 'me',
    llm,
    maxSteps: 6,
    nickname: '小明',
    assistantName: '',
    folders: [],
    appDataDir: dir,
    mcpServers: ['fake'],
    ...(attachments ? { attachments } : {}),
  } as AgentChatSendArgs);
  for (let i = 0; i < 2400 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++)
    await new Promise((x) => setTimeout(x, 50));
  const ev = events.filter((e) => e.runId === r.runId) as (ChatEvent & {
    text?: string;
    toolName?: string;
    args?: unknown;
  })[];
  return {
    answer: ev
      .filter((e) => e.type === 'text')
      .map((e) => e.text ?? '')
      .join('')
      .trim(),
    tools: ev.filter((e) => e.type === 'toolCall').map((e) => `${e.toolName} ${JSON.stringify(e.args)}`),
    errors: ev.filter((e) => e.type === 'error'),
    requests: calls.slice(before).map(({ body, ...c }) => (body ? { ...c, body } : c)),
  };
}

/** 跟 Main 一樣先複製到 attachments/<對話ID>/ */
function attach(threadId: string, name: string, content: Buffer | string, kind: 'image' | 'text') {
  const d = path.join(dir, 'attachments', threadId);
  fs.mkdirSync(d, { recursive: true });
  const file = `1-0-${name}`;
  fs.writeFileSync(path.join(d, file), content);
  return { path: path.join(d, file), name, kind, file };
}

// 情境：第 1 輪 MCP 截圖 48260；第 2 輪附圖片（73915）＋文字檔（KITE-9），兩個都要答
describe(`技術驗證 37：做法 ${MODE}`, { timeout: 600_000 }, () => {
  for (const n of [1, 2])
    it(`第 ${n} 次`, async () => {
      const threadId = `s37-${MODE}-${n}-${Date.now()}`;
      const t1 = await send(threadId, '幫我截圖，看一下畫面上的數字');
      const files = [
        attach(threadId, '圖片.png', digitsPng(NEW), 'image'),
        attach(threadId, '筆記.txt', '會議紀錄\n專案代號 KITE-9\n下次開會 12/10', 'text'),
      ];
      stamped.length = 0;
      const t2 = await send(threadId, '圖片上的數字是多少？文字檔裡的代號是什麼？', files);
      // 存下來的使用者訊息（看時間有沒有被存進去、圖片怎麼存）
      const saved = (await svc.getThread(threadId, 'me')).filter((m) => m.role === 'user');
      const key = `${MODE}-${n}`;
      out[key] = { t1, t2, stamped: [...stamped], saved: JSON.parse(JSON.stringify(saved).replace(/"[A-Za-z0-9+/=]{300,}"/g, '"<base64>"')) };
      console.log(JSON.stringify({ answer: t2.answer, tools: t2.tools, stamped, requests: t2.requests.map((r) => ({ s: r.status, old: r.hasOld, new: r.hasNew, lastUser: r.lastUser.slice(0, 120) })) }, null, 1));
      // 第 2 輪：沒有一個請求帶舊截圖
      expect(t2.requests.some((r) => r.hasOld)).toBe(false);
    });
});
