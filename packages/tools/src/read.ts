// 讀檔案內容（docs/07 §3.1 第 3 項、§4.2）：文字類直接讀，PDF 先抽出文字
// 只有一套讀法（2026-12-08：原本讀文件工具另有一個會截斷的 readText，修附件時沒一起換掉）：
// readPages 讀出每頁的文字；附件放進 /附件 的全文（readFullText）、讀文件工具分段讀（readDocument）都用它
import fs from 'node:fs';
import path from 'node:path';
import { extractText, getDocumentProxy, registerImageDecoders } from 'unpdf';
import { ATTACHMENT_MAX_FILE_BYTES, attachmentKind, extsText, mbText } from '@projecta/shared';

/**
 * 讀文件工具一次最多回傳多少字（整頁為單位；一頁就超過的切在這裡，後面的用 page、offset 接著讀，07 §3.1）。
 * 比送給模型前的上限（core 的 OTHER_RESULT_MAX 40,000）小，留給欄位名稱和「從哪裡接著讀」
 */
export const DOCUMENT_CHARS_PER_CALL = 30_000;

export type ReadResult =
  | { ok: true; text: string; pages?: number }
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

/** 檔案太大（上限跟附件同一個；讀文件、讀表都用）：回傳原因，沒超過是 null */
export async function tooBig(file: string): Promise<string | null> {
  const { size } = await fs.promises.stat(file);
  if (size <= ATTACHMENT_MAX_FILE_BYTES) return null;
  return `檔案太大（${mbText(size)}），最多 ${mbText(ATTACHMENT_MAX_FILE_BYTES)}`;
}

/**
 * 讀之前的檢查（種類、大小）：通過回傳 null。
 * withText：文字檔也讀（讀全文）；讀文件只讀 PDF 和 Office 檔，原因照各自讀得到的寫（全面檢查 01-33）
 */
async function precheck(file: string, withText: boolean): Promise<{ ok: false; reason: string } | null> {
  const kind = attachmentKind(file);
  if (kind === 'text' && !withText) return { ok: false, reason: '這是文字檔，讀文件只讀 PDF 和 Office 檔' };
  if (kind !== 'pdf' && kind !== 'office' && !(withText && kind === 'text'))
    return {
      ok: false,
      reason: withText
        ? `只能讀文字類（${extsText('text')}）、PDF 和 Office 檔（${extsText('office')}）`
        : `讀文件只讀 PDF 和 Office 檔（${extsText('office')}）`,
    };
  const big = await tooBig(file);
  return big ? { ok: false, reason: big } : null;
}

/** 文字類的內容拿掉 UTF-8 BOM（Excel 存的 CSV 常有，不拿掉第一個欄位名稱前面會多一個看不見的字）：附件、計算的 readText 都用 */
export const stripBom = (raw: string) => (raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
const readPlain = async (file: string) => stripBom(await fs.promises.readFile(file, 'utf8'));

/** extra：pdf.js 其他的參數（畫頁面時給 CanvasFactory） */
const openPdf = async (file: string, extra: Record<string, unknown> = {}) => {
  const url = cMapUrl();
  return getDocumentProxy(new Uint8Array(await fs.promises.readFile(file)), {
    ...extra,
    ...(url ? { cMapUrl: url, cMapPacked: true, useWorkerFetch: false, BinaryDataFactory: LocalBinaryData } : {}),
  } as never);
};
/**
 * 分頁的文件（PDF、Office 檔）每頁的文字（拿掉前後空白）；PDF 整份沒有文字是掃描檔（呼叫的地方改成每頁畫成圖片：renderPdfPages）
 */
export async function readPages(
  file: string,
): Promise<{ ok: true; pages: string[] } | { ok: false; reason: string; scanned?: true }> {
  const bad = await precheck(file, false);
  if (bad) return bad;
  return attachmentKind(file) === 'office' ? officePages(file) : pdfPages(file);
}

/** PDF、Office 檔讀不出來時的原因（讀文件、讀表同一句） */
export const FILE_BROKEN = '檔案損壞、有密碼或格式不正確';

/** 用 officeparser 讀 Office 檔（讀文件、讀表共用，用到才載入）；壞掉、有密碼的會丟英文錯誤，這裡回 null 讓呼叫的人寫 FILE_BROKEN */
export async function parseOfficeFile(file: string) {
  const { parseOffice } = await import('officeparser');
  return parseOffice(file, { extractAttachments: false, ocr: false }).catch(() => null);
}

/**
 * Office 檔轉成 Markdown（技術驗證 59，officeparser）：表格保留成 Markdown 表格、簡報含講者備註。
 * 頁的分法：簡報一張投影片一頁、試算表一個工作表一頁（前面標工作表名稱：輸出不印，從 AST 的 sheetName 補）、Word 整份一頁。
 * AST 的 metadata 清掉再轉：不然 Markdown 開頭會有作者、建立時間（模型用不到）。不做 OCR（圖片裡的字讀不到），用到才載入
 */
async function officePages(file: string): Promise<{ ok: true; pages: string[] } | { ok: false; reason: string }> {
  const ast = await parseOfficeFile(file);
  if (!ast) return { ok: false, reason: FILE_BROKEN };
  ast.metadata = {} as typeof ast.metadata;
  const all = ast.content;
  const units = all.some((n) => n.type === 'slide' || n.type === 'sheet') ? all.map((n) => [n]) : [all];
  const pages: string[] = [];
  for (const unit of units) {
    ast.content = unit;
    // 每張投影片、每個工作表前面的分隔線（---）拿掉：頁碼標記已經分開了
    const md = String((await ast.to('md')).value)
      .replace(/^---[ \t]*\r?\n/, '')
      .trim();
    const sheet = (unit[0]?.metadata as { sheetName?: string } | undefined)?.sheetName;
    pages.push(unit[0]?.type === 'sheet' && sheet ? `## 工作表：${sheet}\n\n${md}` : md);
  }
  if (!pages.some(Boolean)) return { ok: false, reason: '這個檔案裡沒有文字' };
  return { ok: true, pages };
}

async function pdfPages(
  file: string,
): Promise<{ ok: true; pages: string[] } | { ok: false; reason: string; scanned?: true }> {
  // 壞掉、有密碼的 PDF：pdf.js 丟英文錯誤，換成跟 Office 檔同一句（全面檢查 08E-41）
  const doc = await openPdf(file).catch(() => null);
  if (!doc) return { ok: false, reason: FILE_BROKEN };
  // 用完釋放 pdf.js 的文件物件（全面檢查 01-9）
  const { text } = await extractText(doc, { mergePages: false }).finally(() => void doc.loadingTask.destroy());
  const pages = text.map((t) => String(t).trim());
  if (!pages.some(Boolean)) return { ok: false, reason: '這份 PDF 沒有文字（可能是掃描的圖片）', scanned: true };
  return { ok: true, pages };
}

/** 頁碼標記：模型問第幾頁時先用搜尋找到那一行 */
export const markPage = (n: number, text: string) => `--- 第 ${n} 頁 ---\n${text}`;

/**
 * 讀出全文、不截斷（附件放進 /附件 讓模型自己讀，07 §4.9）：PDF、Office 檔每頁前面標「--- 第 N 頁 ---」
 */
export async function readFullText(file: string): Promise<ReadResult> {
  const bad = await precheck(file, true);
  if (bad) return bad;
  if (attachmentKind(file) === 'text') return { ok: true, text: await readPlain(file) };
  const r = await readPages(file);
  if (!r.ok) return r;
  return { ok: true, pages: r.pages.length, text: r.pages.map((t, i) => markPage(i + 1, t)).join('\n\n') };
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
  try {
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
  } finally {
    // 用完釋放 pdf.js 的文件物件（全面檢查 01-9）
    void doc.loadingTask.destroy();
  }
}
