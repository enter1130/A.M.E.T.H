// 技術驗證 31：掃描版 PDF 能不能用 Mastra 原生的做法（PDF 原檔交給模型）讓 gemma 讀（2026-12-07）
// 起因：技術驗證 30 決定讀不到的附件換成一行說明；使用者問 Mastra 有沒有處理掃描 PDF 的方案。
//   Mastra 沒有 OCR，原生做法是把 PDF 原檔當 file part 交給模型（workspace 的 read_file 也是這樣）。
//   Mastra 帶的 AI SDK（openai-compatible）會把 PDF 送成 {type:"file", file:{file_data:"data:application/pdf;base64,…"}}，
//   SGLang 收不收這個格式、gemma 讀不讀得到，沒實測過（技術驗證 25 只記了「應該處理不了」）。
// 測：
//   A 掃描版 PDF（只有一張數字圖片、沒有文字層）當 file part 交給 gemma → 收不收、讀不讀得到數字
//   B 對照：同一張圖當圖片交給 gemma → 讀不讀得到（不收 PDF 時，「每頁轉成圖片」這條路行不行）
// 公司的伺服器是共用的：A、B 各 1 次請求，不重跑。用 fetch 包一層記下實際送了幾次、回了什麼狀態
// 執行：PowerShell，在專案根目錄 npx vitest run -c spikes/31-scanned-pdf/vitest.config.ts
import fs from 'node:fs';
import zlib from 'node:zlib';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { afterAll, describe, expect, it } from 'vitest';
import { readFullText } from '../../packages/tools/src/read.js';

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const model = { id: `custom/${env.MODEL_ID!.replace(/^custom\//, '')}`, url: env.MODEL_URL, apiKey: env.API_KEY };

const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync('spikes/31-scanned-pdf/out.json', JSON.stringify(out, null, 2)));

// ---------- 記下實際送出的請求（不改內容） ----------
const calls: { url: string; status?: number; contentTypes: string[]; error?: string; body?: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  let contentTypes: string[] = [];
  try {
    const b = JSON.parse(String(init?.body ?? '{}'));
    contentTypes = (b.messages ?? [])
      .flatMap((m: { content: unknown }) => (Array.isArray(m.content) ? m.content : [{ type: typeof m.content }]))
      .map((p: { type: string }) => p.type);
  } catch {
    /* 不是 JSON */
  }
  const c: (typeof calls)[number] = { url: url.replace(/\/\/[^/]+/, '//<伺服器>'), contentTypes };
  calls.push(c);
  try {
    const res = await realFetch(input, init);
    c.status = res.status;
    if (!res.ok) c.body = (await res.clone().text()).slice(0, 800);
    return res;
  } catch (e) {
    c.error = (e as Error).message;
    throw e;
  }
};

// ---------- 掃描版的頁面：5×7 點陣數字畫成灰階圖 ----------
const NUMBER = '73915';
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
const SCALE = 16;
const PAD = 2; // 點陣格
const cols = NUMBER.length * 6 - 1 + PAD * 2;
const rows = 7 + PAD * 2;
const W = cols * SCALE;
const H = rows * SCALE;
/** 每列一個 byte 陣列（0 黑、255 白） */
const pixels: Buffer[] = Array.from({ length: H }, (_, y) => {
  const row = Buffer.alloc(W, 255);
  const gy = Math.floor(y / SCALE) - PAD;
  if (gy < 0 || gy >= 7) return row;
  for (let x = 0; x < W; x++) {
    const gx = Math.floor(x / SCALE) - PAD;
    if (gx < 0) continue;
    const ch = NUMBER[Math.floor(gx / 6)];
    const cx = gx % 6;
    if (ch && cx < 5 && GLYPH[ch]![gy]![cx] === '1') row[x] = 0;
  }
  return row;
});

/** 只有一張圖片、沒有文字層的 PDF（掃描檔的樣子） */
function scannedPdf(): Buffer {
  const img = zlib.deflateSync(Buffer.concat(pixels));
  const pw = 612;
  const ph = 792;
  const dw = 480;
  const dh = Math.round((dw * H) / W);
  const content = `q ${dw} 0 0 ${dh} 66 ${ph - 150 - dh} cm /Im1 Do Q`;
  const objs: Buffer[] = [
    Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
    Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>`,
    ),
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.length} >>\nstream\n`,
        'latin1',
      ),
      img,
      Buffer.from('\nendstream'),
    ]),
    Buffer.from(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`),
  ];
  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n')];
  let len = chunks[0]!.length;
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(len);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n')]);
    chunks.push(b);
    len += b.length;
  });
  let tail = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  tail += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  tail += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${len}\n%%EOF\n`;
  chunks.push(Buffer.from(tail));
  return Buffer.concat(chunks);
}

/** 同一張圖存成 PNG（對照組） */
function png(): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (b: Buffer) => {
    let c = 0xffffffff;
    for (const x of b) c = crcTable[(c ^ x) & 0xff]! ^ (c >>> 8);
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
  ihdr[8] = 8; // 8 bit
  ihdr[9] = 0; // 灰階
  const raw = Buffer.concat(pixels.map((r) => Buffer.concat([Buffer.from([0]), r])));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const QUESTION = '這份附件上寫的數字是多少？只回數字；看不到內容就回「看不到」。';
const agent = new Agent({ id: 's31', name: 's31', instructions: '你是助理。', model: model as never });
agent.__setLogger(noopLogger);

async function ask(file: { type: 'file'; data: Uint8Array; mediaType: string; filename?: string } | { type: 'image'; image: Uint8Array; mediaType: string }) {
  const before = calls.length;
  const types: string[] = [];
  const errors: unknown[] = [];
  let text = '';
  try {
    const stream = await agent.stream([{ role: 'user', content: [file, { type: 'text', text: QUESTION }] }] as never);
    for await (const c of stream.fullStream as AsyncIterable<{ type: string; payload?: { text?: string; error?: unknown } }>) {
      types.push(c.type);
      if (c.type === 'text-delta') text += c.payload?.text ?? '';
      if (c.type === 'error') errors.push(String((c.payload?.error as Error)?.message ?? c.payload?.error));
    }
  } catch (e) {
    errors.push(`丟錯：${(e as Error).message}`);
  }
  return { answer: text.trim(), types: [...new Set(types)], errors, requests: calls.slice(before) };
}

describe('技術驗證 31：掃描版 PDF 交給 gemma', { timeout: 180_000 }, () => {
  const pdf = scannedPdf();
  fs.mkdirSync('spikes/31-scanned-pdf/files', { recursive: true });
  fs.writeFileSync('spikes/31-scanned-pdf/files/掃描.pdf', pdf);
  fs.writeFileSync('spikes/31-scanned-pdf/files/掃描.png', png());

  it('前置：App 現在讀這份 PDF → 沒有文字（確定是掃描檔的樣子）', async () => {
    const r = await readFullText('spikes/31-scanned-pdf/files/掃描.pdf');
    out.appRead = r;
    expect(r.ok).toBe(false);
  });

  it('A 掃描版 PDF 原檔交給 gemma（Mastra 原生做法）', async () => {
    out.A_pdfFilePart = await ask({ type: 'file', data: new Uint8Array(pdf), mediaType: 'application/pdf', filename: '掃描.pdf' });
  });

  it('B 對照：同一張圖當圖片交給 gemma', async () => {
    out.B_image = await ask({ type: 'image', image: new Uint8Array(png()), mediaType: 'image/png' });
    out.number = NUMBER;
  });
});
