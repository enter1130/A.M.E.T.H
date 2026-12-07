// 技術驗證 38：改好的 App（附件放進 /附件，也放進這則訊息，存進對話紀錄；07 §4.9）實際跑 gemma（2026-12-07）
// 起因：技術驗證 37 的做法 C 有用，使用者決定照建議改 App：內容存進紀錄、文件附讀檔工具一次的量（其餘在 /附件）
// 測（不包任何東西，直接用 App 的 MastraService、ChatQueue、createModel、/附件；公司的 gemma）：
//   A：上一輪 MCP 截圖 48260，這一輪附圖片 73915＋文字檔 KITE-9；再追問圖片的數字（之後幾輪也看得到）
//   B（2 次）：大文件 4 萬多字，答案在最後一條；看會不會去讀後面，還是說「沒有提到」（技術驗證 25 的風險）
// 執行：PowerShell，在專案根目錄 npx vitest run -c spikes/38-attachments-in-message/vitest.config.ts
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

// 接在之前的紀錄後面
const OUT = 'spikes/38-attachments-in-message/out.json';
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's38-'));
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

const brief = (r: Awaited<ReturnType<typeof send>>) => ({
  answer: r.answer,
  tools: r.tools,
  requests: r.requests.map((x) => ({ s: x.status, old: x.hasOld, new: x.hasNew, body: x.body })),
});

describe('技術驗證 38：改好的 App，附件放進訊息', { timeout: 600_000 }, () => {
  // A：同技術驗證 35～37 的情境，再追問一次（之後幾輪也看得到）
  it('A 上一輪 MCP 截圖，這一輪附圖片＋文字檔；再追問', async () => {
    const threadId = `s38-a-${Date.now()}`;
    const t1 = await send(threadId, '幫我截圖，看一下畫面上的數字');
    const files = [
      attach(threadId, '圖片.png', digitsPng(NEW), 'image'),
      attach(threadId, '筆記.txt', '會議紀錄\n專案代號 KITE-9\n下次開會 12/10', 'text'),
    ];
    const t2 = await send(threadId, '圖片上的數字是多少？文字檔裡的代號是什麼？', files);
    const t3 = await send(threadId, '剛剛附的圖片，數字再說一次，倒過來念');
    const saved = (await svc.getThread(threadId, 'me')).filter((m) => m.role === 'user').map((m) => m.text);
    out.A = { t1: brief(t1), t2: brief(t2), t3: brief(t3), saved };
    console.log(JSON.stringify(out.A, null, 1));
    expect(t2.requests.some((r) => r.hasOld)).toBe(false);
  });

  // B：大文件（4 萬多字），答案在最後面：訊息裡只附前面一段，看模型會不會去讀後面，還是說「沒有提到」（技術驗證 25 的風險）
  const BIG =
    Array.from({ length: 800 }, (_, i) => `第 ${i + 1} 條　一般規定的內容，照公司規章辦理。`.padEnd(50, '。')).join('\n') +
    '\n第 801 條　加班餐費每人 185 元。\n';
  // C：技術驗證 25 那份會議紀錄（6 萬多字）和失敗的那題：問中間的主題（海獺計畫，第 150 節），附的那段裡沒有
  //   技術驗證 25 B～B3（附開頭 3,000 字）gemma 都直接說沒有
  let seed = 25;
  const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
  const pick = <T,>(a: T[]) => a[rnd(a.length)]!;
  const NAMES = ['林雅婷', '陳志明', '王怡君', '張家豪', '李佩珊', '黃俊傑', '吳淑芬', '劉建宏', '蔡宜蓁', '楊冠宇', '許美玲', '鄭宗翰'];
  const TOPICS = ['真空腔體保養', '濺鍍靶材採購', '產線排程', '客戶驗收', '品質異常處理', '新人訓練', '設備搬遷', '軟體更新', '安全衛生稽核', '庫存盤點'];
  const SENTS = [
    '與會人員確認目前進度符合預期，下次會議再追蹤細節。',
    '討論後決定先維持現行做法，等供應商回覆報價再調整。',
    '現場反映交接文件不夠清楚，請負責人補充操作步驟與注意事項。',
    '本週的量測數據已整理完成，偏差在允許範圍內，不需要額外處理。',
    '有人提出可以把部分流程自動化，先評估成本與導入時間。',
    '請各單位在週五前回報需求，彙整後送主管核准。',
    '上次提到的問題已改善，後續觀察兩週再決定是否結案。',
    '會中提醒年底前要完成相關文件歸檔，避免稽核時找不到資料。',
  ];
  const sections: string[] = [];
  for (let i = 1; i <= 300; i++) {
    const owner = pick(NAMES);
    const budget = (rnd(90) + 10) * 1000;
    const date = `2026/${String(rnd(12) + 1).padStart(2, '0')}/${String(rnd(28) + 1).padStart(2, '0')}`;
    const topic = pick(TOPICS);
    let body = Array.from({ length: 6 }, () => pick(SENTS)).join('');
    if (i === 150) body += '另外，海獺計畫正式延期，延期原因是供應商的分子幫浦交期延到明年三月，試產改到四月以後。';
    sections.push(`第 ${i} 節　${topic}\n會議日期：${date}\n負責人：${owner}\n預算：新台幣 ${budget.toLocaleString('en-US')} 元\n${body}\n`);
  }
  const MEETINGS = `年度專案會議紀錄彙編\n\n${sections.join('\n')}`;
  for (const n of [1, 2])
    it(`C 技術驗證 25 的中間主題題目（第 ${n} 次）`, async () => {
      const threadId = `s38-c${n}-${Date.now()}`;
      const r = await send(threadId, '海獺計畫為什麼延期？', [attach(threadId, '會議紀錄彙編.txt', MEETINGS, 'text')]);
      out[`C${n}`] = brief(r);
      console.log(JSON.stringify(out[`C${n}`], null, 1));
    });

  for (const n of [1, 2])
    it(`B 大文件，答案在最後面（第 ${n} 次）`, async () => {
      const threadId = `s38-b${n}-${Date.now()}`;
      const r = await send(threadId, '加班餐費每人多少錢？', [attach(threadId, '規章.txt', BIG, 'text')]);
      out[`B${n}`] = brief(r);
      console.log(JSON.stringify(out[`B${n}`], null, 1));
    });
});
