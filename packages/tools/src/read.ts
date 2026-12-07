// 讀檔案內容（docs/07 §3.1 第 3 項、§4.2）：文字類直接讀，PDF 先抽出文字
// readText：App 的讀文件工具（超過 30,000 字截斷）；readFullText：附件放進 /附件 的全文（07 §4.9）
import fs from 'node:fs';
import path from 'node:path';
import { extractText, getDocumentProxy, registerImageDecoders } from 'unpdf';

export const TEXT_EXTS = ['.txt', '.md', '.csv', '.json', '.log'];
export const PDF_EXTS = ['.pdf'];
export const IMAGE_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif'];
/** App 的讀文件工具每個檔案最多 30,000 字（07 §3.1） */
export const MAX_CHARS = 30_000;
/** 讀取前檢查大小：PDF、文字類 20 MB（07 §4.3） */
export const MAX_READ_BYTES = 20 * 1024 * 1024;

export type ReadResult =
  | { ok: true; text: string; truncated?: { originalLength: number }; pages?: number }
  /** scanned：PDF 沒有文字（掃描的），可以每頁畫成圖片（renderPdfPages） */
  | { ok: false; reason: string; scanned?: true };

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

/** extra：pdf.js 其他的參數（畫頁面時給 CanvasFactory） */
const openPdf = async (file: string, extra: Record<string, unknown> = {}) => {
  const url = cMapUrl();
  return getDocumentProxy(new Uint8Array(await fs.promises.readFile(file)), {
    ...extra,
    ...(url ? { cMapUrl: url, cMapPacked: true, useWorkerFetch: false, BinaryDataFactory: LocalBinaryData } : {}),
  } as never);
};
const NO_PDF_TEXT = '這份 PDF 沒有文字（可能是掃描的圖片），第一版無法讀取';

export async function readText(file: string): Promise<ReadResult> {
  const bad = await precheck(file);
  if (bad) return bad;
  if (kindOf(file) === 'text') return { ok: true, ...cut(await readPlain(file)) };
  const { text, totalPages } = await extractText(await openPdf(file), { mergePages: true });
  const t = String(text).trim();
  if (!t) return { ok: false, reason: NO_PDF_TEXT, scanned: true };
  return { ok: true, pages: totalPages, ...cut(t) };
}

const markPages = (pages: string[]) => pages.map((t, i) => `--- 第 ${i + 1} 頁 ---\n${t}`).join('\n\n');

/**
 * 讀出全文、不截斷（附件放進 /附件 讓模型自己讀，07 §4.9）：PDF 每頁前面標「--- 第 N 頁 ---」，
 * 模型問第幾頁時先用搜尋找到那一行
 */
export async function readFullText(file: string): Promise<ReadResult> {
  const bad = await precheck(file);
  if (bad) return bad;
  if (kindOf(file) === 'text') return { ok: true, text: await readPlain(file) };
  const { text, totalPages } = await extractText(await openPdf(file), { mergePages: false });
  const pages = text.map((t) => String(t).trim());
  if (!pages.some(Boolean)) return { ok: false, reason: NO_PDF_TEXT, scanned: true };
  return { ok: true, pages: totalPages, text: markPages(pages) };
}

/** 掃描版 PDF 一次給模型看幾頁：附件放進訊息的、讀文件工具一次回傳的（07 §4.9 ①，技術驗證 39） */
export const SCANNED_PAGES_SHOWN = 5;
/** 掃描版 PDF 每頁畫成圖片的倍數：2 是 A4 約 1190×1684（技術驗證 39：1.5、2 gemma 都讀得到，真的掃描檔字小，取 2） */
export const PAGE_SCALE = 2;

/**
 * 掃描版 PDF 每頁畫成 PNG（07 §4.6，技術驗證 39）：pdf.js 的 page.render 畫在 @napi-rs/canvas 上，跟 unpdf 的
 * renderPageAsImage 同樣的步驟。不直接用它：理由同 LocalBinaryData，在 utilityProcess 裡 unpdf、pdf.js 都不認為自己在 Node，
 * renderPageAsImage 直接拒絕，pdf.js 改用瀏覽器的做法（document 建 canvas、濾鏡、字型）。所以用 getDocument 公開的參數
 * 給它 Node 裡的預設：CanvasFactory（同 pdf.js 的 BaseCanvasFactory，畫在 @napi-rs/canvas 上）、FilterFactory（不做事，
 * 同 NodeFilterFactory）、disableFontFace。@napi-rs/canvas 是原生模組，用到才載入（載不到只影響掃描檔，不影響 Agent 啟動）
 */
export async function renderPdfPages(
  file: string,
  /** 只畫其中幾頁（讀文件工具一次看幾頁）；沒給就全部（附件每頁都放進 /附件） */
  range: { from: number; count: number } = { from: 1, count: Infinity },
): Promise<{ pages: number; images: Uint8Array[] }> {
  const { createCanvas, DOMMatrix, Path2D } = await import('@napi-rs/canvas');
  type Canvas = ReturnType<typeof createCanvas>;
  class CanvasFactory {
    create(width: number, height: number) {
      const canvas = createCanvas(Math.ceil(width), Math.ceil(height));
      return { canvas, context: canvas.getContext('2d') };
    }
    reset(cc: { canvas: Canvas }, width: number, height: number) {
      cc.canvas.width = Math.ceil(width);
      cc.canvas.height = Math.ceil(height);
    }
    destroy(cc: { canvas: Canvas | null; context: unknown }) {
      if (cc.canvas) cc.canvas.width = cc.canvas.height = 0;
      cc.canvas = null;
      cc.context = null;
    }
    getNoAlphaContext(canvas: Canvas) {
      return canvas.getContext('2d', { alpha: false });
    }
  }
  const none = () => 'none';
  class FilterFactory {
    addFilter = none;
    addHCMFilter = none;
    addAlphaFilter = none;
    addLuminosityFilter = none;
    addKnockoutFilter = none;
    addHighlightHCMFilter = none;
    addSelectionHCMFilter = none;
    addSelectionFilter = none;
    createSelectionStyle = () => null;
    destroy() {}
  }
  // pdf.js 畫圖要用的 DOMMatrix、Path2D 用 @napi-rs/canvas 的（unpdf 在 Node 裡也是這樣放）；掃描檔常見的 JBIG2、JPEG 2000 要解碼器
  Object.assign(globalThis, { DOMMatrix, ...('Path2D' in globalThis ? {} : { Path2D }) });
  registerImageDecoders();
  const doc = await openPdf(file, { CanvasFactory, FilterFactory, disableFontFace: true });
  const out: Uint8Array[] = [];
  const last = Math.min(doc.numPages, range.from + range.count - 1);
  for (let i = Math.max(1, range.from); i <= last; i++) {
    const page = await doc.getPage(i);
    const viewport = page.getViewport({ scale: PAGE_SCALE });
    const { canvas } = new CanvasFactory().create(viewport.width, viewport.height);
    await page.render({ canvas: canvas as never, viewport }).promise;
    out.push(new Uint8Array(await canvas.encode('png')));
    page.cleanup();
  }
  return { pages: doc.numPages, images: out };
}
