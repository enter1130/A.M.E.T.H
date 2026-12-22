// 技術驗證 109：授權資料夾裡的圖片（read_file）跟附件的規則不一樣（全面檢查 08E-27）
// 問題：① 附件不收的格式（svg、bmp）從資料夾讀，現在會怎麼送給模型、gemma 的伺服器收不收？
//       ② 超過上限的圖（5 MB 以上）從資料夾讀，現在模型拿到什麼？
//       ③ 對照：一般的小 PNG
// 跟 App 一樣：MastraService＋ChatQueue，授權一個資料夾，每種問 1 次（流量要小，LLM 伺服器是共用的）。
// 送出去的請求裡記圖片的格式和大小（不改請求），伺服器回的狀態碼也記
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/109-folder-image-rules/vitest.config.ts
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/109-folder-image-rules';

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
let url = String(env.MODEL_URL ?? '').replace(/\/+$/, '');
if (!/\/v1$/.test(url)) url += '/v1';
const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: String(env.MODEL_ID).replace(/^[^/]+\//, ''),
  url,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: false,
});

// ---- 測試用的圖 ----
function png(w: number, h: number, px: (x: number, y: number) => [number, number, number]): Buffer {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) raw.set(px(x, y), y * (w * 3 + 1) + 1 + x * 3);
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 1 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function bmp(w: number, h: number, rgb: [number, number, number]): Buffer {
  const row = Math.ceil((w * 3) / 4) * 4;
  const b = Buffer.alloc(54 + row * h);
  b.write('BM', 0);
  b.writeUInt32LE(b.length, 2);
  b.writeUInt32LE(54, 10);
  b.writeUInt32LE(40, 14);
  b.writeInt32LE(w, 18);
  b.writeInt32LE(h, 22);
  b.writeUInt16LE(1, 26);
  b.writeUInt16LE(24, 28);
  b.writeUInt32LE(row * h, 34);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) b.set([rgb[2], rgb[1], rgb[0]], 54 + y * row + x * 3);
  return b;
}
const SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="120"><rect width="200" height="120" fill="#1e5bd8"/>' +
  '<text x="20" y="70" font-size="36" fill="#ffffff">ABC123</text></svg>';

const CASES: { file: string; data: () => Buffer; q: string }[] = [
  { file: '標誌.svg', data: () => Buffer.from(SVG), q: '請看「/private/標誌.svg」這張圖片，告訴我底色是什麼顏色、上面寫了什麼字。' },
  { file: '色塊.bmp', data: () => bmp(64, 64, [220, 30, 30]), q: '請看「/private/色塊.bmp」這張圖片，告訴我是什麼顏色。' },
  {
    file: '大圖.png',
    // 右半邊是亂數雜訊（壓不小，整張超過 5 MB），左半邊綠色
    data: () => {
      const noise = crypto.randomBytes(2400 * 1800 * 3);
      return png(2400, 1800, (x, y) => {
        const i = (y * 2400 + x) * 3;
        return x < 800 ? [20, 160, 40] : [noise[i]!, noise[i + 1]!, noise[i + 2]!];
      });
    },
    q: '請看「/private/大圖.png」這張圖片，告訴我左半邊是什麼顏色。',
  },
  { file: '小圖.png', data: () => png(64, 64, () => [240, 200, 0]), q: '請看「/private/小圖.png」這張圖片，告訴我是什麼顏色。' },
];

// 送出去的請求：記每則訊息裡圖片的格式和大小、伺服器回的狀態（不改請求）
let sent: { images: { mediaType: string; kb: number }[]; status?: number }[] = [];
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!u.includes('/chat/completions') || typeof init?.body !== 'string') return origFetch(input, init);
  const body = JSON.parse(init.body) as { messages: { content: unknown }[] };
  const images = body.messages.flatMap((m) =>
    Array.isArray(m.content)
      ? (m.content as { type: string; image_url?: { url: string } }[]).flatMap((p) => {
          const d = p.type === 'image_url' ? p.image_url?.url : undefined;
          const mt = d?.match(/^data:([^;]+);base64,/)?.[1];
          return d ? [{ mediaType: mt ?? '(網址)', kb: Math.round((d.length * 3) / 4 / 1024) }] : [];
        })
      : [],
  );
  const rec: (typeof sent)[number] = { images };
  sent.push(rec);
  const r = await origFetch(input, init);
  rec.status = r.status;
  return r;
}) as typeof fetch;

const rows: Record<string, unknown>[] = [];
afterAll(() => fs.writeFileSync(`${DIR}/out.json`, JSON.stringify(rows, null, 2)));

it('每種圖問一次', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike109-'));
  const folder = path.join(root, 'private');
  fs.mkdirSync(folder);
  for (const c of CASES) fs.writeFileSync(path.join(folder, c.file), c.data());
  const svc = new MastraService({ dataDir: root });
  svc.bridge = { request: async () => ({}) } as never;
  // ONLY=大圖.png,小圖.png 只跑這幾題（第二輪）
  const only = process.env.ONLY?.split(',');
  for (const c of CASES.filter((x) => !only || only.includes(x.file))) {
    sent = [];
    const events: ChatEvent[] = [];
    const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
      runner: svc.runner,
      resumer: svc.resumer,
      describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
    });
    const r = queue.send({
      text: c.q,
      // 每題一個個人檔案：第一輪共用一個，後面兩題模型沒讀圖就照前面的記憶回答「藍色」
      resourceId: `p${CASES.indexOf(c)}`,
      llm: llm(),
      maxSteps: 6,
      nickname: '測試者',
      assistantName: '',
      folders: [folder],
      ownFolder: path.join(root, 'own'),
      appDataDir: root,
      mcpServers: [],
    } as unknown as AgentChatSendArgs);
    const mine = () => events.filter((e) => e.runId === r.runId);
    for (let i = 0; i < 3600 && !mine().some((e) => e.type === 'finish'); i++) {
      for (const e of mine()) if (e.type === 'approvalRequired') queue.respond(r.runId, { decision: 'deny' });
      await new Promise((x) => setTimeout(x, 50));
    }
    const ev = mine();
    rows.push({
      檔案: c.file,
      大小KB: Math.round(fs.statSync(path.join(folder, c.file)).size / 1024),
      工具: ev.flatMap((e) =>
        e.type === 'toolCall' ? [`${e.toolName} ${JSON.stringify(e.args).slice(0, 120)}`] : [],
      ),
      工具結果: ev.flatMap((e) => (e.type === 'toolResult' ? [JSON.stringify(e).slice(0, 300)] : [])),
      送出的圖片: sent.map((s) => ({ 圖: s.images, 狀態: s.status })),
      回答: ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join(''),
      錯誤: ev.flatMap((e) => (e.type === 'error' ? [`${e.category}：${e.message}｜${(e.detail ?? '').slice(0, 600)}`] : [])),
    });
  }
});
