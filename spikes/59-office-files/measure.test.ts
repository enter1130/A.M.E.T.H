// 技術驗證 59：Office 檔（docx、xlsx、pptx）用 officeparser 轉成文字，內容對不對、gemma 讀得懂嗎
// 起因：使用者（2026-12-09）：Office 檔讀不了，要自己轉成 PDF 或文字，看看解決方案。
//   Mastra 原生的 FileUploadProcessor／UnsupportedFileHandler 只把檔案丟進沙箱給模型用指令處理，本身不解析 Office 檔；
//   App 沒有沙箱（不讓模型在電腦上跑指令），所以看能不能跟 PDF 一樣：讀成文字，接在同一條路（readFullText）。
// 套件：officeparser（MIT，一個套件讀 docx、xlsx、pptx；用的 pdf.js 跟 App 同版本；OCR 用到才載入 tesseract.js）
// A. 轉換：自己產生三份中文檔（docx 出差報告含表格、xlsx 報價單兩個工作表含公式、pptx 三頁含表格和講者備註），
//    轉成 text 和 md 兩種，檢查每個事實都在、表格同一列的值在同一行、工作表／投影片順序、公式取得到結果、花多少時間
// B. 模型：照 App 的附件流程（MastraService＋ChatQueue，附件 kind=text、readFullText 換成 officeparser，只在測試裡換），
//    每份檔案問一題要讀表格才答得出來的，各 RUNS 次（預設 2）
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/59-office-files/vitest.config.ts
//   只跑轉換：$env:B='0'；次數：$env:RUNS='2'
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as docx from 'docx';
import ExcelJS from 'exceljs';
import { parseOffice } from 'officeparser';
import PptxGenJS from 'pptxgenjs';
import { afterAll, beforeAll, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';

const OFFICE = ['.docx', '.xlsx', '.pptx'];
/** 轉成什麼格式交給模型：md 保留表格（A 的結果決定） */
const FORMAT = (process.env.FORMAT ?? 'md') as 'md' | 'text';
/**
 * 轉成文字：工作表名稱在 AST（sheet 的 metadata.sheetName）但輸出不印，在每個工作表前面加一個標題；
 * md 開頭的 YAML（作者、建立時間）拿掉，模型用不到
 */
async function officeText(file: string, fmt: 'md' | 'text' = FORMAT) {
  const ast = await parseOffice(file, { extractAttachments: false, ocr: false });
  const nodes = ast.content as { type: string; text?: string; metadata?: { sheetName?: string; level?: number }; children?: unknown[] }[];
  ast.content = nodes.flatMap((n) => {
    if (n.type !== 'sheet' || !n.metadata?.sheetName) return [n];
    const t = `工作表：${n.metadata.sheetName}`;
    return [{ type: 'heading', text: t, children: [{ type: 'text', text: t }], metadata: { level: 2 } }, n];
  }) as typeof ast.content;
  return String((await ast.to(fmt)).value).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n+/, '');
}

vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  return {
    ...m,
    readFullText: async (file: string) =>
      OFFICE.includes(path.extname(file).toLowerCase())
        ? { ok: true, text: await officeText(file) }
        : m.readFullText(file),
  };
});
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/59-office-files';
const FILES = path.join(DIR, 'files');
const RUNS = Number(process.env.RUNS ?? 2);
const RUN_B = process.env.B !== '0';

// ---------- 產生測試檔 ----------
async function makeDocx(file: string) {
  const { Document, Packer, Paragraph, HeadingLevel, Table, TableRow, TableCell, TextRun } = docx;
  const cell = (t: string) => new TableCell({ children: [new Paragraph(t)] });
  const row = (...c: string[]) => new TableRow({ children: c.map(cell) });
  const doc = new Document({
    sections: [
      {
        children: [
          new Paragraph({ text: '出差報告', heading: HeadingLevel.HEADING_1 }),
          new Paragraph({ children: [new TextRun('出差人：王小明　地點：新竹科學園區')] }),
          new Paragraph('期間：2026/11/3～2026/11/5，拜訪客戶討論真空設備保養合約。'),
          new Paragraph({ text: '費用明細', heading: HeadingLevel.HEADING_2 }),
          new Table({
            rows: [row('項目', '金額', '備註'), row('交通', '1,280', '高鐵來回'), row('住宿', '4,600', '兩晚'), row('餐費', '900', ''), row('合計', '6,780', '')],
          }),
          new Paragraph('結論：客戶同意明年續約，下次拜訪安排在一月。'),
        ],
      },
    ],
  });
  fs.writeFileSync(file, await Packer.toBuffer(doc));
}

async function makeXlsx(file: string) {
  const wb = new ExcelJS.Workbook();
  const s = wb.addWorksheet('報價');
  s.addRow(['品名', '數量', '單價', '小計']);
  s.addRow(['真空幫浦', 2, 85000, { formula: 'B2*C2', result: 170000 }]);
  s.addRow(['密封圈', 50, 120, { formula: 'B3*C3', result: 6000 }]);
  s.addRow(['安裝工資', 1, 12000, { formula: 'B4*C4', result: 12000 }]);
  s.addRow(['合計', '', '', { formula: 'SUM(D2:D4)', result: 188000 }]);
  const n = wb.addWorksheet('備註');
  n.addRow(['交期', '下單後 45 天']);
  n.addRow(['付款', '月結 60 天']);
  n.addRow(['有效期限', '2027/01/31']);
  await wb.xlsx.writeFile(file);
}

async function makePptx(file: string) {
  const p = new PptxGenJS();
  p.addSlide().addText('2027 年度計畫', { x: 1, y: 2, w: 8, h: 1, fontSize: 36 });
  const s2 = p.addSlide();
  s2.addText('年度目標', { x: 0.5, y: 0.3, w: 9, h: 0.8, fontSize: 28 });
  s2.addText(
    [
      { text: '營收成長 12%', options: { bullet: true, breakLine: true } },
      { text: '新增 3 個客戶', options: { bullet: true, breakLine: true } },
      { text: '保養合約續約率 90%', options: { bullet: true } },
    ],
    { x: 0.5, y: 1.3, w: 9, h: 3 },
  );
  s2.addNotes('營收目標還要跟業務部確認，下週三前回覆。');
  const s3 = p.addSlide();
  s3.addText('季度里程碑', { x: 0.5, y: 0.3, w: 9, h: 0.8, fontSize: 28 });
  s3.addTable(
    [
      ['季度', '里程碑'],
      ['Q1', '完成新機台試產'],
      ['Q2', '取得 ISO 認證'],
      ['Q3', '海外展覽'],
    ],
    { x: 0.5, y: 1.3, w: 9 },
  );
  await p.writeFile({ fileName: file });
}

// ---------- A. 轉換 ----------
/** 每份檔案應該讀得到的事實；同一列的值要在同一行（表格沒有被拆散） */
const FACTS: Record<string, { has: string[]; sameLine: string[][]; order?: string[] }> = {
  '出差報告.docx': {
    has: ['出差報告', '王小明', '新竹科學園區', '2026/11/3', '費用明細', '高鐵來回', '6,780', '一月'],
    sameLine: [['住宿', '4,600', '兩晚'], ['合計', '6,780']],
    order: ['出差人', '費用明細', '交通', '合計', '結論'],
  },
  '報價單.xlsx': {
    has: ['報價', '備註', '真空幫浦', '170000', '188000', '45 天', '月結 60 天', '2027/01/31'],
    sameLine: [['真空幫浦', '2', '85000', '170000'], ['交期', '下單後 45 天']],
    order: ['品名', '真空幫浦', '合計', '交期'],
  },
  '年度計畫.pptx': {
    has: ['2027 年度計畫', '營收成長 12%', '新增 3 個客戶', '業務部', '取得 ISO 認證'],
    sameLine: [['Q2', '取得 ISO 認證']],
    order: ['2027 年度計畫', '年度目標', '季度里程碑'],
  },
};

type Row = Record<string, unknown>;
const out: { 轉換: Row[]; 模型: Row[]; 轉出的文字: Record<string, Record<string, string>> } = {
  轉換: [],
  模型: [],
  轉出的文字: {},
};
let dataDir: string;
let svc: MastraService;

beforeAll(async () => {
  fs.mkdirSync(FILES, { recursive: true });
  await makeDocx(path.join(FILES, '出差報告.docx'));
  await makeXlsx(path.join(FILES, '報價單.xlsx'));
  await makePptx(path.join(FILES, '年度計畫.pptx'));
}, 60_000);
afterAll(() => fs.writeFileSync(`${DIR}/out.json`, JSON.stringify(out, null, 2)));

it('A. 轉換', async () => {
  for (const [name, f] of Object.entries(FACTS)) {
    out.轉出的文字[name] = {};
    for (const fmt of ['text', 'md'] as const) {
      const t0 = performance.now();
      const text = await officeText(path.join(FILES, name), fmt);
      const ms = Math.round(performance.now() - t0);
      out.轉出的文字[name][fmt] = text;
      const lines = text.split(/\r?\n/);
      const pos = (s: string) => text.indexOf(s);
      const row = {
        檔案: name,
        格式: fmt,
        毫秒: ms,
        少了: f.has.filter((s) => !text.includes(s)),
        同一列被拆開: f.sameLine.filter((g) => !lines.some((l) => g.every((s) => l.includes(s)))).map((g) => g.join('／')),
        順序對: (f.order ?? []).every((s, i, a) => pos(s) >= 0 && (i === 0 || pos(a[i - 1]) < pos(s))),
        字數: text.length,
      };
      out.轉換.push(row);
      console.log(name, fmt, `${ms}ms`, '少了', JSON.stringify(row.少了), '拆開', JSON.stringify(row.同一列被拆開), '順序', row.順序對);
    }
  }
}, 120_000);

// ---------- B. 模型（App 的附件流程） ----------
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
  reasoning: true,
});

const ASK: Record<string, { q: string; want: RegExp[] }> = {
  '出差報告.docx': { q: '住宿花了多少？備註寫什麼？', want: [/4,?600/, /兩晚/] },
  '報價單.xlsx': { q: '密封圈的小計是多少？付款條件是什麼？', want: [/6,?000/, /月結\s*60/] },
  '年度計畫.pptx': { q: 'Q2 的里程碑是什麼？講者備註提醒了什麼？', want: [/ISO/, /業務部/] },
};

it.runIf(RUN_B)('B. 模型讀附件回答', async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike59-'));
  svc = new MastraService({ dataDir });
  for (let n = 1; n <= RUNS; n++)
    for (const [name, a] of Object.entries(ASK)) {
      const threadId = `t-${Object.keys(ASK).indexOf(name)}-${n}`;
      const attDir = path.join(dataDir, 'attachments', threadId);
      fs.mkdirSync(attDir, { recursive: true });
      const file = `f${n}${path.extname(name)}`;
      fs.copyFileSync(path.join(FILES, name), path.join(attDir, file));
      const events: ChatEvent[] = [];
      const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
        runner: svc.runner,
        resumer: svc.resumer,
        describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
      });
      const t0 = Date.now();
      const r = queue.send({
        text: a.q,
        threadId,
        resourceId: 'p',
        llm: llm(),
        maxSteps: 8,
        nickname: '測試者',
        assistantName: '',
        folders: [],
        appDataDir: dataDir,
        attachments: [{ path: path.join(attDir, file), name, kind: 'text', file }],
      } as AgentChatSendArgs);
      const mine = () => events.filter((e) => e.runId === r.runId);
      for (let i = 0; i < 3600 && !mine().some((e) => e.type === 'finish'); i++) await new Promise((x) => setTimeout(x, 50));
      const ev = mine();
      const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
      const row = {
        檔案: name,
        n,
        秒: Math.round((Date.now() - t0) / 1000),
        答對: a.want.every((w) => w.test(answer)),
        工具: ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : [])),
        回答: answer.slice(0, 400),
        錯誤: ev.flatMap((e) => (e.type === 'error' ? [`${e.message}`.slice(0, 200)] : [])),
      };
      out.模型.push(row);
      console.log(name, n, `${row.秒}s`, '答對', row.答對, '工具', JSON.stringify(row.工具));
    }
}, 1_800_000);
