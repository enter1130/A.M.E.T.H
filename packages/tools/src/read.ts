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

export async function readText(file: string): Promise<ReadResult> {
  const kind = kindOf(file);
  if (kind !== 'text' && kind !== 'pdf')
    return { ok: false, reason: '第一版只能讀文字類（txt、md、csv、json、log）和 PDF' };
  const st = await fs.promises.stat(file);
  if (st.size > MAX_READ_BYTES)
    return { ok: false, reason: `檔案太大（${(st.size / 1024 / 1024).toFixed(1)} MB），最多 20 MB` };
  if (kind === 'text') {
    const raw = await fs.promises.readFile(file, 'utf8');
    // 拿掉 UTF-8 BOM（Excel 存的 CSV 常有）
    return { ok: true, ...cut(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw) };
  }
  const url = cMapUrl();
  const doc = await getDocumentProxy(
    new Uint8Array(await fs.promises.readFile(file)),
    url ? ({ cMapUrl: url, cMapPacked: true, useWorkerFetch: false, BinaryDataFactory: LocalBinaryData } as never) : {},
  );
  const { text, totalPages } = await extractText(doc, { mergePages: true });
  const t = String(text).trim();
  if (!t) return { ok: false, reason: '這份 PDF 沒有文字（可能是掃描的圖片），第一版無法讀取' };
  return { ok: true, pages: totalPages, ...cut(t) };
}
