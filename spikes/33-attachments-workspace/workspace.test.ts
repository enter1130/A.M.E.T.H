// 技術驗證 33：附件不分大小，一律放進 Mastra Workspace 的 /附件，讓模型用 read_file 讀（2026-12-07）
// 起因：現在小附件（不到 30,000 字）直接放進訊息、大附件放進 /附件 讓模型用工具讀，同一種東西兩套做法；
//   使用者：「同一種東西不要分大小」「變慢沒差」。
// 統一的做法：PDF、文字類轉成文字存進 /附件，圖片也放進 /附件；訊息裡每個附件只有一行標記寫在哪裡。
//   圖片用 Mastra read_file 原生的 mediaTypes（['image/*']）交給模型（reference-workspace-workspace-class.md）
// 測（公司的 gemma，各 2 次）：
//   A 小 PDF（報價單）：gemma 會不會去讀、答得對不對
//   B 小文字檔（筆記）：同上
//   C 圖片：read_file 把圖片當工具結果交給 gemma，SGLang 收不收、gemma 看不看得懂
// 公司的伺服器是共用的：6 次問答，每次約 2 個請求；不重跑
// 執行：PowerShell，在專案根目錄 npx vitest run -c spikes/33-attachments-workspace/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { LocalFilesystem, Workspace, WORKSPACE_TOOLS } from '@mastra/core/workspace';
import { afterAll, describe, it } from 'vitest';
import { DEFAULT_PERSONA } from '../../packages/shared/src/models.js';
import { readAttachment } from '../../packages/tools/src/read.js';

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const model = { id: `custom/${env.MODEL_ID!.replace(/^custom\//, '')}`, url: env.MODEL_URL, apiKey: env.API_KEY };

const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync('spikes/33-attachments-workspace/out.json', JSON.stringify(out, null, 2)));

// ---------- 記下實際送出的請求（只記狀態和內容種類） ----------
const calls: { status?: number; contentTypes: string[]; body?: string }[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith('http')) return realFetch(input, init);
  let contentTypes: string[] = [];
  try {
    const b = JSON.parse(String(init?.body ?? '{}'));
    contentTypes = (b.messages ?? []).flatMap((m: { role: string; content: unknown }) =>
      Array.isArray(m.content)
        ? m.content.map((p: { type: string }) => `${m.role}:${p.type}`)
        : [`${m.role}:${typeof m.content}`],
    );
  } catch {
    /* 不是 JSON */
  }
  const c: (typeof calls)[number] = { contentTypes };
  calls.push(c);
  const res = await realFetch(input, init);
  c.status = res.status;
  if (!res.ok) c.body = (await res.clone().text()).slice(0, 600);
  return res;
};

// ---------- 附件：照 App 的樣子轉好放進 /附件 ----------
/** 最小的 PDF：每頁一行英文字（同 packages/tools/src/read.test.ts） */
function makePdf(pages: string[]): Buffer {
  const objs: string[] = [];
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  pages.forEach((t, i) => {
    const stream = `BT /F1 14 Tf 72 720 Td (${t}) Tj ET`;
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
    );
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let s = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(s.length);
    s += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  s += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(s, 'latin1');
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike33-'));
const mountDir = path.join(root, 'attachments', 'thread-x', 'fulltext');
fs.mkdirSync(mountDir, { recursive: true });

/** 每個附件的標記：只寫在哪裡（大附件現在的寫法，拿掉「內容太長」） */
const mark = (name: string, kind: string, where: string, extra = '') =>
  `<附件 name="${name}" kind="${kind}" 說明="${extra}全文在 /附件/${where}，用讀檔、搜尋的工具讀"/>\n`;

const ws = new Workspace({
  id: 'files',
  name: '檔案',
  mounts: { '/附件': new LocalFilesystem({ basePath: mountDir, readOnly: true, instructions: '' }) },
  tools: {
    [WORKSPACE_TOOLS.FILESYSTEM.DELETE]: { enabled: false },
    [WORKSPACE_TOOLS.FILESYSTEM.AST_EDIT]: { enabled: false },
    // 圖片用 read_file 原生的媒體交給模型；PDF 不會在 /附件（只有轉好的 .txt）
    [WORKSPACE_TOOLS.FILESYSTEM.READ_FILE]: { mediaTypes: ['image/*'], maxOutputTokens: 10_000 } as never,
  },
});
const agent = new Agent({
  id: 's33',
  name: 's33',
  instructions: DEFAULT_PERSONA,
  model: model as never,
  workspace: ws,
});
agent.__setLogger(noopLogger);

async function ask(marker: string, question: string) {
  const before = calls.length;
  const t0 = Date.now();
  const tools: { name: string; args: unknown; result?: string }[] = [];
  const errors: string[] = [];
  let text = '';
  try {
    const stream = await agent.stream([{ role: 'user', content: [{ type: 'text', text: marker + question }] }] as never, {
      maxSteps: 6,
    });
    for await (const c of stream.fullStream as AsyncIterable<{ type: string; payload?: Record<string, unknown> }>) {
      const p = c.payload ?? {};
      if (c.type === 'text-delta') text += String(p.text ?? '');
      if (c.type === 'tool-call') tools.push({ name: String(p.toolName), args: p.args });
      if (c.type === 'tool-result') {
        const t = tools.find((x) => !x.result);
        if (t) t.result = JSON.stringify(p.result, (k, v) => (k === 'data' || k === 'image' ? '<圖>' : v)).slice(0, 300);
      }
      if (c.type === 'error') errors.push(String((p.error as Error)?.message ?? p.error));
    }
  } catch (e) {
    errors.push(`丟錯：${(e as Error).message}`);
  }
  return { answer: text.trim(), ms: Date.now() - t0, tools, errors, requests: calls.slice(before) };
}

describe('技術驗證 33：附件一律放 /附件', { timeout: 600_000 }, () => {
  it('A 小 PDF（報價單）', async () => {
    fs.writeFileSync(path.join(root, 'q.pdf'), makePdf(['QUOTE Q-2026-118  ITEM: VACUUM PUMP x3  TOTAL NT$ 48,750']));
    const r = await readAttachment(path.join(root, 'q.pdf'));
    if (!r.ok) throw new Error('PDF 讀不到');
    fs.writeFileSync(path.join(mountDir, '1-0-報價單.pdf.txt'), r.text);
    const m = mark('報價單.pdf', 'pdf', '1-0-報價單.pdf.txt', '1 頁；');
    out.A = [await ask(m, '這份報價單的總金額是多少？'), await ask(m, '這份報價單的總金額是多少？')];
  });

  it('B 小文字檔（筆記）', async () => {
    fs.writeFileSync(path.join(mountDir, '1-0-筆記.txt'), '會議筆記\n專案代號是 ORCA-77，下次開會 12/15。\n');
    const m = mark('筆記.txt', 'text', '1-0-筆記.txt');
    out.B = [await ask(m, '專案代號是什麼？'), await ask(m, '專案代號是什麼？')];
  });

  it('C 圖片（read_file 交給模型）', async () => {
    fs.copyFileSync('spikes/31-scanned-pdf/files/掃描.png', path.join(mountDir, '1-0-數字.png'));
    const m = `<附件 name="數字.png" kind="image" 說明="圖片在 /附件/1-0-數字.png，用讀檔的工具看"/>\n`;
    out.C = [await ask(m, '圖上的數字是多少？只回數字'), await ask(m, '圖上的數字是多少？只回數字')];
  });
});
