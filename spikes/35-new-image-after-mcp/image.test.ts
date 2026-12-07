// 技術驗證 35：上一輪 MCP 回傳截圖、這一輪附新圖片，gemma 看的是哪一張（2026-12-07）
// 起因：使用者附了一張新圖片問內容，回答描述的卻是上一輪 MCP 的截圖。
//   原因：tool-output.ts 把整個請求裡「最近一次工具」的圖片附在使用者訊息；這一輪還沒讀新圖片時，
//   最近一次工具是上一輪的截圖，舊截圖就被附上，gemma 當成使用者剛附的圖
// 修正：只附這一輪（使用者最後一則之後）的工具圖片
// 測（App 實際的流程：MastraService、ChatQueue、createModel 的整理、/附件；公司的 gemma，2 段對話、每段約 4 個請求）：
//   第 1 輪：假的 MCP 截圖工具回傳數字圖片 48260
//   第 2 輪：附一張數字圖片 73915，問圖上的數字
//   看：第 2 輪的請求有沒有帶舊截圖、gemma 有沒有用 read_file 讀新圖片、回答是不是 73915
// 執行：PowerShell，在專案根目錄 npx vitest run -c spikes/35-new-image-after-mcp/vitest.config.ts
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

// 分次跑（S35_RUNS=3）：接在之前的紀錄後面
const OUT = 'spikes/35-new-image-after-mcp/out.json';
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
  try {
    const b = JSON.parse(body) as {
      messages?: { role: string; content: unknown; tool_calls?: { function: { name: string } }[] }[];
      tools?: { function: { name: string } }[];
    };
    tools = (b.messages ?? []).flatMap((m) => (m.tool_calls ?? []).map((t) => t.function.name));
    offered = (b.tools ?? []).map((t) => t.function.name);
    lastUser = JSON.stringify((b.messages ?? []).filter((m) => m.role === 'user').at(-1)?.content ?? '').slice(0, 300);
  } catch {
    /* 不是 JSON */
  }
  const c: Call = { hasOld: body.includes(oldB64), hasNew: body.includes(newB64), tools, offered, lastUser };
  calls.push(c);
  const res = await realFetch(input, init);
  c.status = res.status;
  if (!res.ok) c.body = (await res.clone().text()).slice(0, 600);
  return res;
};

// ---------- App 的流程 ----------
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's35-'));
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
  const ev = events.filter((e) => e.runId === r.runId) as (ChatEvent & { text?: string; toolName?: string })[];
  return {
    answer: ev
      .filter((e) => e.type === 'text')
      .map((e) => e.text ?? '')
      .join('')
      .trim(),
    tools: [...new Set(ev.filter((e) => e.type === 'toolCall').map((e) => e.toolName))],
    errors: ev.filter((e) => e.type === 'error'),
    requests: calls.slice(before).map(({ body, ...c }) => (body ? { ...c, body } : c)),
  };
}

describe('技術驗證 35：上一輪 MCP 截圖、這一輪附新圖片', { timeout: 600_000 }, () => {
  for (const n of (process.env.S35_RUNS ?? '1,2').split(',').map(Number))
    it(`第 ${n} 段對話`, async () => {
      const threadId = `s35-${n}-${Date.now()}`;
      const t1 = await send(threadId, '幫我截圖，看一下畫面上的數字');
      // 附件：跟 Main 一樣先複製到 attachments/<對話ID>/
      const d = path.join(dir, 'attachments', threadId);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(d, '1-0-圖片.png'), digitsPng(NEW));
      const t2 = await send(threadId, '這張圖片上的數字是多少？', [
        { path: path.join(d, '1-0-圖片.png'), name: '圖片.png', kind: 'image', file: '1-0-圖片.png' },
      ]);
      out[`段${n}`] = { t1, t2 };
      console.log(JSON.stringify(out[`段${n}`], null, 1));
      // 第 2 輪：沒有一個請求帶舊截圖
      expect(t2.requests.some((c) => c.hasOld)).toBe(false);
    });
});
