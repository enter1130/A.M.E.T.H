// 讀檔案內容（docs/07 §3.1 第 3 項、§4.2）：文字類直接讀，PDF 先抽出文字；超過 30,000 字截斷
// 附件（07 §4）也用同一套
import fs from 'node:fs';
import path from 'node:path';
import { extractText, getDocumentProxy } from 'unpdf';

export const TEXT_EXTS = ['.txt', '.md', '.csv', '.json', '.log'];
export const PDF_EXTS = ['.pdf'];
export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
/** 交給 LLM 的文字每個檔案最多 30,000 字（07 §3.1、§4.3） */
export const MAX_CHARS = 30_000;
/** 讀取前檢查大小：PDF、文字類 20 MB（07 §4.3） */
export const MAX_READ_BYTES = 20 * 1024 * 1024;

export type ReadResult =
  { ok: true; text: string; truncated?: { originalLength: number }; pages?: number } | { ok: false; reason: string };

/** pdf.js 的 CMap 檔資料夾（字型沒內嵌的中文 PDF 要用；Main 用環境變數交給 Agent） */
const cMapUrl = () => {
  const dir = process.env.AGENT_PDF_CMAPS;
  return dir ? dir.split(path.sep).join('/').replace(/\/?$/, '/') : undefined;
};

/**
 * pdf.js 讀 CMap 檔的方式：在 Electron 的 utilityProcess 裡，pdf.js 不認為自己在 Node（process.type 是 utility），
 * 會改用 fetch 讀，讀不到本機檔案；所以自己給一個直接讀檔的（pdf.js 6 的 BinaryDataFactory）
 */
class LocalBinaryData {
  private readonly cMapUrl: string | null;
  constructor(o: { cMapUrl?: string | null }) {
    this.cMapUrl = o.cMapUrl ?? null;
  }
  async fetch({ kind, filename }: { kind: string; filename: string }): Promise<Uint8Array> {
    if (kind !== 'cMapUrl' || !this.cMapUrl) throw new Error(`沒有 ${kind} 資料`);
    return new Uint8Array(await fs.promises.readFile(this.cMapUrl + path.basename(filename)));
  }
}

export function kindOf(file: string): 'text' | 'pdf' | 'image' | null {
  const ext = path.extname(file).toLowerCase();
  if (TEXT_EXTS.includes(ext)) return 'text';
  if (PDF_EXTS.includes(ext)) return 'pdf';
  if (IMAGE_EXTS.includes(ext)) return 'image';
  return null;
}

const cut = (text: string): { text: string; truncated?: { originalLength: number } } =>
  text.length > MAX_CHARS ? { text: text.slice(0, MAX_CHARS), truncated: { originalLength: text.length } } : { text };

/** 讀之前的檢查（種類、大小）：通過回傳 null */
async function precheck(file: string): Promise<{ ok: false; reason: string } | null> {
  const kind = kindOf(file);
  if (kind !== 'text' && kind !== 'pdf')
    return { ok: false, reason: '第一版只能讀文字類（txt、md、csv、json、log）和 PDF' };
  const st = await fs.promises.stat(file);
  if (st.size > MAX_READ_BYTES)
    return { ok: false, reason: `檔案太大（${(st.size / 1024 / 1024).toFixed(1)} MB），最多 20 MB` };
  return null;
}

/** 文字類：拿掉 UTF-8 BOM（Excel 存的 CSV 常有） */
const readPlain = async (file: string) => {
  const raw = await fs.promises.readFile(file, 'utf8');
  return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
};

const openPdf = async (file: string) => {
  const url = cMapUrl();
  return getDocumentProxy(
    new Uint8Array(await fs.promises.readFile(file)),
    url ? ({ cMapUrl: url, cMapPacked: true, useWorkerFetch: false, BinaryDataFactory: LocalBinaryData } as never) : {},
  );
};
const NO_PDF_TEXT = '這份 PDF 沒有文字（可能是掃描的圖片），第一版無法讀取';

export async function readText(file: string): Promise<ReadResult> {
  const bad = await precheck(file);
  if (bad) return bad;
  if (kindOf(file) === 'text') return { ok: true, ...cut(await readPlain(file)) };
  const { text, totalPages } = await extractText(await openPdf(file), { mergePages: true });
  const t = String(text).trim();
  if (!t) return { ok: false, reason: NO_PDF_TEXT };
  return { ok: true, pages: totalPages, ...cut(t) };
}

/** 跟 unpdf 的 mergePages 一樣合併各頁（readText 的結果不變） */
const mergePages = (pages: string[]) =>
  pages
    .join('\n')
    .replace(/[^\S\n]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
const markPages = (pages: string[]) => pages.map((t, i) => `--- 第 ${i + 1} 頁 ---\n${t}`).join('\n\n');

/**
 * 附件（07 §4.9）：只解析一次，同時給截斷的內容和（超過上限時）全文。
 * 原本先 readText、超過上限再 readFullText，大的 PDF 會從頭解析兩次（2026-12-07）
 */
export async function readAttachment(file: string): Promise<ReadResult & { full?: string }> {
  const bad = await precheck(file);
  if (bad) return bad;
  if (kindOf(file) === 'text') {
    const plain = await readPlain(file);
    const c = cut(plain);
    return { ok: true, ...c, ...(c.truncated ? { full: plain } : {}) };
  }
  const { text, totalPages } = await extractText(await openPdf(file), { mergePages: false });
  const merged = mergePages(text.map(String));
  if (!merged) return { ok: false, reason: NO_PDF_TEXT };
  const c = cut(merged);
  return {
    ok: true,
    pages: totalPages,
    ...c,
    ...(c.truncated ? { full: markPages(text.map((t) => String(t).trim())) } : {}),
  };
}

/**
 * 讀出全文、不截斷（大附件讓模型自己讀，07 §4.9）：PDF 每頁前面標「--- 第 N 頁 ---」，
 * 模型問第幾頁時先用搜尋找到那一行
 */
export async function readFullText(file: string): Promise<ReadResult> {
  const bad = await precheck(file);
  if (bad) return bad;
  if (kindOf(file) === 'text') return { ok: true, text: await readPlain(file) };
  const { text, totalPages } = await extractText(await openPdf(file), { mergePages: false });
  const pages = text.map((t) => String(t).trim());
  if (!pages.some(Boolean)) return { ok: false, reason: NO_PDF_TEXT };
  return { ok: true, pages: totalPages, text: markPages(pages) };
}
