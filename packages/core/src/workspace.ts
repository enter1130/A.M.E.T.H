// 本機檔案和附件：一個 Mastra Workspace（07 §3、§4.9、09 §24、技術驗證 26、33）
// 用原生的 CompositeFilesystem 把這個個人檔案的授權資料夾、這段對話的附件掛成一棵樹，模型只看到一套工具：
//   /附件         attachments/<對話ID>/fulltext/（唯讀）：附件的原始檔（圖片、PDF、Office 檔、文字類），PDF、Word、簡報另外有
//                 讀出來的文字（.txt），試算表沒有；不分大小（07 §4.9）：跟授權資料夾一樣，讀檔、搜尋、讀文件、讀表都用樹裡的路徑；
//                 附的那一則訊息裡也有（圖片、文件前面一段，技術驗證 37），之後要再看、看後面的從這裡讀
//   /助理的資料夾 這個個人檔案的助理的資料夾（App 資料夾的 files/<個人檔案 ID>，UI-34）：一直掛著，沒說存哪裡、路徑只有檔名時存這裡
//   /下載、/文件… 授權資料夾（各掛一支 LocalFilesystem）
//   /MCP輸出      本機 MCP 程式的工作資料夾 tmp/mcp/（MCP 存的檔案，例如截圖；搬得走、複製得走，不能在裡面存檔，McpOutputFilesystem）
// Workspace 自己在系統指示加掛載清單（原生的），模型靠它知道有哪些資料夾；每個資料夾用 Mastra 原生的 displayName 說清楚是什麼
//   （原本只寫「local」，gemma 存檔第一次常只給檔名，技術驗證 93～95、105）
// CSV 開頭補 BOM：助理的資料夾、授權資料夾（存檔的地方）用 CsvBomFilesystem（Mastra 自訂 filesystem 的擴充點）
// 路徑只有檔名時對到助理的資料夾；寫了資料夾（含 / 開頭）但對不到的，錯誤說可以存檔的資料夾在哪（FolderTree，技術驗證 88、105）
// 確認：寫入、修改、建資料夾先問，跟其他工具同一套 Mastra 原生的執行前確認（approval.ts，09 §21）；存不了的地方不問（一定失敗）
import fs from 'node:fs';
import path from 'node:path';
import { CompositeFilesystem, LocalFilesystem, Workspace, WORKSPACE_TOOLS } from '@mastra/core/workspace';
import { pathItem, SCANNED_PAGES_SHOWN, type Ask, type Describe } from '@projecta/tools';
import { ATTACHMENT_MAX_IMAGE_BYTES, IMAGE_MEDIA_TYPES } from '@projecta/shared';
import type { ShrinkImage } from './tool-output.js';

/**
 * 給模型讀的附件放在附件資料夾底下的這個資料夾（刪除對話時跟附件一起刪掉）：檔名照 readableName。
 * 名稱沿用 fulltext（2026-12-07 以前大附件的全文已經在這裡）
 */
export const READABLE_DIR = 'fulltext';
/** 附件在樹裡的位置 */
const ATTACHMENTS_MOUNT = '/附件';
/** 本機 MCP 程式的工作資料夾（App 資料夾的 tmp/mcp）在樹裡的位置（07 §7、技術驗證 27） */
export const MCP_MOUNT = '/MCP輸出';
/** 助理的資料夾在樹裡的位置（UI-34）：助理的名字可以改，所以不用名字 */
export const OWN_MOUNT = '/助理的資料夾';
/** 授權資料夾不能用的名稱 */
const RESERVED = [ATTACHMENTS_MOUNT, MCP_MOUNT, OWN_MOUNT];

/** read_file 一次最多讀多少（09 §24 ⑧）；附件放進訊息的量也是這麼多（07 §4.9，技術驗證 37） */
export const READ_MAX_TOKENS = 10_000;

/**
 * 附件標記的說明：全文在哪；只附了前面一段時，說後面的怎麼讀（技術驗證 26：gemma 自己會用對工具，不用交代）。
 * 「行號不是條號、頁碼」：projectChat 技術驗證 8，沒有這句時問「第 87 條」會讀成第 87 行
 */
export const documentNote = (chars: number, pages: number | undefined, name: string, partial: boolean) =>
  `全文在 ${ATTACHMENTS_MOUNT}/${name}（${chars.toLocaleString('en-US')} 字${pages ? `、${pages} 頁` : ''}）` +
  (partial
    ? '，這裡只附前面一段，後面的用讀檔、搜尋的工具讀；要找第幾條、第幾頁，先用搜尋找到那一行（讀檔工具的行號不是文件裡的條號、頁碼）'
    : '');
/** 試算表：/附件 裡只有原始檔（技術驗證 73） */
export const tableNote = (chars: number, file: string, partial: boolean) =>
  `試算表，原檔在 ${ATTACHMENTS_MOUNT}/${file}（${chars.toLocaleString('en-US')} 字）` +
  (partial ? '，這裡只附前面一段，全部的資料在計算裡用 readTable 讀' : '');
export const imageNote = (name: string) => `原檔在 ${ATTACHMENTS_MOUNT}/${name}`;

/** 掃描版 PDF 每頁的圖片在 /附件 裡的檔名 */
export const pageName = (file: string, page: number) => `${file}-第${page}頁.png`;
export const scannedNote = (file: string, pages: number) =>
  `掃描檔，沒有文字，每頁轉成圖片：${ATTACHMENTS_MOUNT}/${pageName(file, 1)}` +
  (pages > 1 ? `～第${pages}頁.png（共 ${pages} 頁）` : '') +
  (pages > SCANNED_PAGES_SHOWN ? `，這裡只附前 ${SCANNED_PAGES_SHOWN} 頁，其餘的用讀檔的工具看` : '');

/**
 * 授權資料夾掛上去的名稱（07 §3.3）：資料夾的名稱；同名時前面加上一層的名稱（/D槽-下載、/工作-下載）。
 * 保留 /附件、/MCP輸出、/助理的資料夾；路徑不能有斜線
 */
export function folderMounts(folders: readonly string[]): Record<string, string> {
  const clean = (s: string) => s.replace(/[\\/]+/g, '-');
  const parentOf = (f: string) => {
    const up = path.dirname(f);
    return path.basename(up) || `${path.parse(f).root.replace(/[:\\/]+/g, '')}槽`;
  };
  const base = folders.map((f) => clean(path.basename(f) || f));
  const taken = new Set(RESERVED);
  const out: Record<string, string> = {};
  folders.forEach((f, i) => {
    const dup = base.filter((b) => b === base[i]).length > 1 || RESERVED.includes(`/${base[i]}`);
    const name = dup ? `${clean(parentOf(f))}-${base[i]}` : base[i]!;
    let m = `/${name}`;
    for (let n = 2; taken.has(m); n++) m = `/${name}-${n}`;
    taken.add(m);
    out[m] = f;
  });
  return out;
}

const F = WORKSPACE_TOOLS.FILESYSTEM;
/** 會改東西的 Workspace 工具要先問（07 §3.2；寫入照 Mastra 原生的：需確認、會覆寫，09 §24 ⑪）：確認卡的標題 */
const REASONS: Record<string, string> = { [F.WRITE_FILE]: '寫入', [F.EDIT_FILE]: '修改', [F.MKDIR]: '建立資料夾' };
/**
 * tree：這次回答的掛載樹（App 重開後還原確認卡也用當時的設定建一棵）。
 * 存不了的地方（寫了資料夾但對不到、/附件、/MCP輸出）不問：一定會失敗，不用讓使用者先按一次允許，
 * 錯誤直接回給模型改路徑（2026-12-16 技術驗證 93；2026-12-18 加上 /附件、/MCP輸出）。用掛載樹的 canSave 判斷，跟實際寫入同一套對法。
 * 卡上放要做什麼（UI-33）：寫入的整份內容、已經有這個檔案就說會蓋掉（Mastra 的 write_file 預設覆寫）；修改的原本、改成；建立的資料夾
 */
export const workspaceToolAsk =
  (tree: Pick<FolderTree, 'canSave' | 'treePath' | 'exists'>): Describe =>
  async (toolName, args) => {
    const verb = REASONS[toolName];
    if (!verb) return undefined;
    const a = (args ?? {}) as {
      path?: unknown;
      content?: unknown;
      overwrite?: unknown;
      old_string?: unknown;
      new_string?: unknown;
    };
    const p = String(a.path ?? '');
    if (!tree.canSave(p)) return undefined;
    const ask: Ask = { level: 'confirm', reason: `${verb}「${path.posix.basename(p) || p}」` };
    if (toolName === F.WRITE_FILE) {
      const overwrite = a.overwrite !== false && (await tree.exists(p).catch(() => false));
      return {
        ...ask,
        show: { kind: 'text', text: String(a.content ?? ''), ...(overwrite ? { overwrite: true } : {}) },
      };
    }
    if (toolName === F.EDIT_FILE)
      return { ...ask, show: { kind: 'edit', before: String(a.old_string ?? ''), after: String(a.new_string ?? '') } };
    return { ...ask, show: { kind: 'items', items: [pathItem(tree.treePath(p))] } };
  };

/**
 * 這一步做出來的檔案在哪（回答裡的檔案標籤，10 §6.3）：用這次回答的掛載樹算，跟實際寫入同一套對法（只有檔名的在助理的資料夾）。
 * 寫入、修改：參數的路徑（Mastra 的回傳只有絕對路徑才附實際位置「resolved to」，所以不從回傳的文字取）；
 * 複製、搬移：結果裡做成的目的地（to 是資料夾時放進去的那個位置；部分失敗、停止時只有做成的，全面檢查）
 */
export const savedFilesOf =
  (tree: Pick<FolderTree, 'resolveAbsolutePath'>) =>
  (toolName: string, args: unknown, result: unknown): string[] => {
    const at = (p: unknown): string[] => {
      const abs = typeof p === 'string' ? tree.resolveAbsolutePath(p) : undefined;
      return abs ? [abs] : [];
    };
    if (toolName === F.WRITE_FILE || toolName === F.EDIT_FILE)
      return at((args as { path?: unknown } | undefined)?.path);
    if (toolName === 'moveFiles' || toolName === 'copyFiles') {
      const done = (result as { done?: unknown } | undefined)?.done;
      return Array.isArray(done) ? done.flatMap((d) => at((d as { to?: unknown } | undefined)?.to)) : [];
    }
    return [];
  };

interface WorkspaceArgs {
  /** 這個個人檔案的授權資料夾 */
  folders: readonly string[];
  /** 這個個人檔案的助理的資料夾（UI-34）：一直掛著 */
  ownFolder: string;
  /** 這段對話的附件資料夾（attachments/<對話ID>/） */
  attachmentDir: string;
  /** 本機 MCP 程式的工作資料夾（這次有 MCP 工具時才給）：裡面有東西就掛成 /MCP輸出（搬得走，不能存檔，技術驗證 27、86） */
  mcpDir?: string;
  /**
   * 授權資料夾現在還有沒有授權（全面檢查 13、08E-38）：回答中使用者在設定頁移除了，這次回答就不能再讀寫那個資料夾。
   * 沒給就照送出時的清單
   */
  stillAllowed?: (dir: string) => boolean;
  /** 太大的圖片請 Main 縮小（跟 MCP 的圖同一個，技術驗證 80）；沒給就照原樣（太大的不送） */
  shrink?: ShrinkImage;
}

/**
 * read_file 讀到太大的圖片（超過附件的上限）：先縮小再交給模型，跟 MCP 的圖、附件同一個上限（全面檢查 08E-27，技術驗證 109）。
 * 用 Mastra 工作區工具原生的 beforeToolCall：回 proceed false 就用這裡的結果，格式跟 read_file 讀圖片一樣
 * （`__workspaceMedia`，Mastra 的 toModelOutput 照常轉成圖片）。不是太大的圖、縮不了、讀不到都交回 read_file 照常處理
 */
async function shrinkBigImage(tree: FolderTree, input: unknown, shrink: ShrinkImage) {
  const a = (input ?? {}) as { path?: unknown; encoding?: unknown };
  if (typeof a.path !== 'string' || a.encoding) return undefined;
  try {
    const st = await tree.stat(a.path);
    if (!st.mimeType || !IMAGE_MEDIA_TYPES.includes(st.mimeType) || st.size <= ATTACHMENT_MAX_IMAGE_BYTES)
      return undefined;
    const small = await shrink(String(await tree.readFile(a.path, { encoding: 'base64' })));
    if (!small) return undefined;
    return {
      proceed: false as const,
      output: {
        __workspaceMedia: true,
        text: `${st.path} (${st.size} bytes, ${st.mimeType})`,
        mediaType: small.mediaType,
        data: small.data,
      },
    };
  } catch {
    return undefined;
  }
}

/** 資料夾存在而且裡面有東西 */
function hasEntries(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

/**
 * 掛載清單裡的說明（Mastra 原生的 displayName）：原本的「local」存檔第一次就寫對 0/5（技術驗證 95）。
 * 有了助理的資料夾（技術驗證 105）：沒說存哪 5/5 存進助理的資料夾、說了「存到下載」5/5 存進授權資料夾
 */
const OWN_LABEL = '助理自己的資料夾，沒說存哪裡時存這裡';
const FOLDER_LABEL = '使用者授權的資料夾';

/**
 * 存檔的地方（助理的資料夾、授權資料夾）。寫 CSV 時開頭補 BOM（2026-12-15 使用者決定）：沒有的話 Excel 雙擊打開中文是亂碼。
 * Mastra 的 write_file 沒有編碼的選項，用原生的擴充點（自訂 filesystem），寫檔、改檔都經過這裡。只補文字內容：複製（內容是 Buffer）照原樣；已經有的不重複補
 */
class CsvBomFilesystem extends LocalFilesystem {
  constructor(
    basePath: string,
    /** 掛載清單裡這個資料夾的說明 */
    readonly displayName: string,
  ) {
    super({ basePath, instructions: '' });
  }
  override writeFile(...[p, content, options]: Parameters<LocalFilesystem['writeFile']>) {
    const bom = typeof content === 'string' && /\.csv$/i.test(p) && !content.startsWith('\uFEFF');
    return super.writeFile(p, bom ? `\uFEFF${content}` : content, options);
  }
}

/** 錯誤訊息裡說可以存檔的資料夾在哪（/MCP輸出 的錯誤、不在任何資料夾裡的錯誤共用）；一定有助理的資料夾 */
const foldersNote = (folders: readonly string[]) => `可以存檔的資料夾：${folders.join('、')}`;

/**
 * /MCP輸出（2026-12-15，技術驗證 86）：App 的暫存資料夾（App 啟動時刪掉 7 天沒改過的檔案），模型不能在裡面存檔、改檔、建資料夾、
 * 複製或搬進來（使用者說存到不存在的 /文件，gemma 改存到這裡，還說存好了）。錯誤訊息說哪裡可以存（只刪字不加 prompt）。
 * 讀、列出、刪除照原生：搬出去（複製到授權資料夾再刪掉原檔）、複製出去都可以（技術驗證 27：Mastra 的 readOnly 連刪除也擋，搬不走）
 */
class McpOutputFilesystem extends LocalFilesystem {
  /** 掛載清單裡的說明（原本是「local (read-write)」，看起來可以存檔；技術驗證 93、95） */
  readonly displayName = 'App 的暫存（只能搬出、不能存檔）';
  constructor(
    basePath: string,
    /** 可以存檔的資料夾在樹裡的名稱（錯誤訊息用） */
    private readonly folders: readonly string[],
  ) {
    super({ basePath, instructions: '' });
  }
  private refuse(): never {
    throw new Error(
      `${MCP_MOUNT} 是 App 的暫存資料夾，不能在這裡存檔或建資料夾（只能把裡面的檔案搬出去、複製出去）。` +
        foldersNote(this.folders),
    );
  }
  override async writeFile() {
    this.refuse();
  }
  override async appendFile() {
    this.refuse();
  }
  override async mkdir() {
    this.refuse();
  }
  override async copyFile() {
    this.refuse();
  }
  override async moveFile() {
    this.refuse();
  }
}

/**
 * 掛載樹（Mastra 原生的 CompositeFilesystem）。收路徑的方法都先經過 at()：
 * - 路徑只有檔名、沒寫任何資料夾（a.txt、test_dir）時對到助理的資料夾（技術驗證 105：使用者說「建立一個 a.txt」，
 *   gemma 4/5 先只給檔名；對到助理的資料夾後第一次寫入就成功 5/5）。寫了資料夾但對不到的（/文件/a.txt）照樣是錯誤，
 *   打錯的資料夾名稱不會默默建在助理的資料夾裡
 * - 對不到時 Mastra 的錯誤只有「No mount for path」，gemma 一直換路徑試；改成說可以存檔的資料夾在哪
 *   （2026-12-15，技術驗證 88：路徑錯誤平均 2.2 → 1.4 次，不再試 /MCP輸出）。只改訊息文字：錯誤的種類、代碼照原本的（Mastra 列出「.」靠它判斷）
 */
export class FolderTree extends CompositeFilesystem<Record<string, LocalFilesystem>> {
  constructor(
    mounts: Record<string, LocalFilesystem>,
    /** 可以存檔的資料夾在樹裡的名稱（錯誤訊息用） */
    private readonly folders: readonly string[],
    /** 授權資料夾：樹裡的名稱 → 真實路徑，和它現在還有沒有授權（回答中移除的不能再讀寫，全面檢查 13） */
    private readonly granted: { dirs: Record<string, string>; still: (dir: string) => boolean } = {
      dirs: {},
      still: () => true,
    },
  ) {
    super({ mounts });
  }
  /**
   * 路徑實際對到哪裡：對得到資料夾的照原樣；只有檔名的（不是 / 開頭、沒有資料夾）放進助理的資料夾。
   * 對到的授權資料夾已經移除授權：丟錯（所有收路徑的方法都經過這裡，讀、寫、搬、刪、讀文件、讀表都擋）
   */
  private at(p: string): string {
    const q = this.mapped(p);
    const m = super.getMountPathForPath(q);
    const dir = m ? this.granted.dirs[m] : undefined;
    if (dir && !this.granted.still(dir))
      throw new Error(`「${m}」已經移除授權，不能再讀寫。${foldersNote(this.live())}`);
    return q;
  }
  private mapped(p: string): string {
    if (super.getMountPathForPath(p)) return p;
    const name = path.posix.normalize(p.replace(/\\/g, '/'));
    return !/^(\/|\.\.?$)/.test(name) && !name.includes('/') ? `${OWN_MOUNT}/${name}` : p;
  }
  /** 現在還能存檔的資料夾（錯誤訊息用）：移除授權的不列 */
  private live(): string[] {
    return this.folders.filter((m) => {
      const dir = this.granted.dirs[m];
      return !dir || this.granted.still(dir);
    });
  }
  /** 樹裡的完整路徑（確認卡顯示用）：a.txt → /助理的資料夾/a.txt */
  treePath(p: string): string {
    return path.posix.normalize(`/${this.mapped(p).replace(/\\/g, '/').replace(/^\/+/, '')}`);
  }
  /** 這裡能不能存檔（寫入、修改、建資料夾、搬進來、刪除）：只有助理的資料夾、授權資料夾；/附件、/MCP輸出、對不到的都不行 */
  canSave(p: string): boolean {
    return this.getFilesystemForPath(p) instanceof CsvBomFilesystem;
  }
  /**
   * Mastra 的英文錯誤換成看得懂的話，路徑用樹裡的（畫面的步驟、模型都看這句；錯誤類別不變，Mastra 自己的判斷照常，全面檢查 08E-12）。
   * from：這次的路徑（搬移、複製是來源）；to：搬移、複製的目的地（已經有了說的是它）
   */
  private async explain<T>(run: () => Promise<T>, from: string, to?: string): Promise<T> {
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof Error)) throw e;
      const hit = /^No mount for (?:path|source|dest): (.*)$/.exec(e.message);
      if (hit) e.message = `「${hit[1]}」不在任何資料夾裡。${foldersNote(this.live())}`;
      else {
        const said = fsErrorText(
          (e as { code?: unknown }).code,
          e.message,
          this.treePath(from),
          to && this.treePath(to),
        );
        if (said) e.message = said;
      }
      throw e;
    }
  }
  /** 對不到、移除授權的：沒有（不丟錯；確認卡用它判斷要不要問，移除授權的不問、執行時再說原因） */
  private atOrNone(p: string): string | undefined {
    try {
      return this.at(p);
    } catch {
      return undefined;
    }
  }
  override getFilesystemForPath(p: string) {
    const q = this.atOrNone(p);
    return q === undefined ? undefined : super.getFilesystemForPath(q);
  }
  override getMountPathForPath(p: string) {
    const q = this.atOrNone(p);
    return q === undefined ? undefined : super.getMountPathForPath(q);
  }
  override resolveAbsolutePath(p: string) {
    return super.resolveAbsolutePath(this.at(p));
  }
  // async：移除授權時丟的錯是 rejected promise，呼叫的地方 .catch 接得到
  override async exists(p: string) {
    return super.exists(this.at(p));
  }
  override async isFile(p: string) {
    return super.isFile(this.at(p));
  }
  override async isDirectory(p: string) {
    return super.isDirectory(this.at(p));
  }
  override readFile(...[p, o]: Parameters<CompositeFilesystem['readFile']>) {
    return this.explain(() => super.readFile(this.at(p), o), p);
  }
  override writeFile(...[p, c, o]: Parameters<CompositeFilesystem['writeFile']>) {
    return this.explain(() => super.writeFile(this.at(p), c, o), p);
  }
  override appendFile(...[p, c]: Parameters<CompositeFilesystem['appendFile']>) {
    return this.explain(() => super.appendFile(this.at(p), c), p);
  }
  override deleteFile(...[p, o]: Parameters<CompositeFilesystem['deleteFile']>) {
    return this.explain(() => super.deleteFile(this.at(p), o), p);
  }
  override copyFile(...[src, dest, o]: Parameters<CompositeFilesystem['copyFile']>) {
    return this.explain(() => super.copyFile(this.at(src), this.at(dest), o), src, dest);
  }
  override moveFile(...[src, dest, o]: Parameters<CompositeFilesystem['moveFile']>) {
    return this.explain(() => super.moveFile(this.at(src), this.at(dest), o), src, dest);
  }
  override readdir(...[p, o]: Parameters<CompositeFilesystem['readdir']>) {
    return this.explain(() => super.readdir(this.at(p), o), p);
  }
  override mkdir(...[p, o]: Parameters<CompositeFilesystem['mkdir']>) {
    return this.explain(() => super.mkdir(this.at(p), o), p);
  }
  override rmdir(...[p, o]: Parameters<CompositeFilesystem['rmdir']>) {
    return this.explain(() => super.rmdir(this.at(p), o), p);
  }
  override stat(...[p]: Parameters<CompositeFilesystem['stat']>) {
    return this.explain(() => super.stat(this.at(p)), p);
  }
}

/**
 * Mastra 檔案錯誤（FilesystemError 的 code）換成中文：認得的回一句，不認得的回 undefined（照原文）。
 * 找不到的寫法跟讀文件、讀表一樣「找不到：路徑」。要先讀過、被別的程式改過（EREAD_REQUIRED、ESTALE）照原文：裡面有教模型怎麼做
 */
function fsErrorText(code: unknown, message: string, from: string, to?: string): string | undefined {
  switch (code) {
    case 'ENOENT':
      return message.startsWith('Directory') ? `找不到資料夾：${from}` : `找不到：${from}`;
    case 'EEXIST':
      return `已經有同名的了：${to ?? from}`;
    case 'EISDIR':
      return `這是資料夾，不是檔案：${from}`;
    case 'ENOTDIR':
      return `這不是資料夾：${from}`;
    case 'ENOTEMPTY':
      return `資料夾裡面還有東西：${from}`;
    case 'EACCES':
      return `沒有權限：${from}`;
    default:
      return undefined;
  }
}

/** buildWorkspace 給的 Workspace（掛載樹組成的） */
export type FilesWorkspace = ReturnType<typeof buildWorkspace>;

/** 這次回答的 Workspace：一定有助理的資料夾（UI-34），所以每次都有檔案工具 */
export function buildWorkspace(a: WorkspaceArgs) {
  // 授權資料夾只掛還在的：Mastra 用工具前會 init，LocalFilesystem 的 init 會把不存在的 basePath 建出來，
  // 使用者刪掉的授權資料夾會被建回來（技術驗證 26 第 5 部分）。助理的資料夾是 App 的，沒有就讓它建（第一次用到時）
  const present = a.folders.filter((f) => {
    try {
      return fs.statSync(f).isDirectory();
    } catch {
      return false;
    }
  });
  const folders = folderMounts(present);
  const mounts: Record<string, LocalFilesystem> = {};
  const readable = path.join(a.attachmentDir, READABLE_DIR);
  // 指示給空字串：每個資料夾不另外加字，只有 Workspace 原生的掛載清單
  if (hasEntries(readable))
    mounts[ATTACHMENTS_MOUNT] = new LocalFilesystem({ basePath: readable, readOnly: true, instructions: '' });
  const saves = [OWN_MOUNT, ...Object.keys(folders)];
  if (a.mcpDir && hasEntries(a.mcpDir)) mounts[MCP_MOUNT] = new McpOutputFilesystem(a.mcpDir, saves);
  mounts[OWN_MOUNT] = new CsvBomFilesystem(a.ownFolder, OWN_LABEL);
  for (const [m, dir] of Object.entries(folders)) mounts[m] = new CsvBomFilesystem(dir, FOLDER_LABEL);
  // 沒有沙箱，傳自己的掛載樹跟傳 mounts 一樣（Mastra 用 mounts 時也是建一個 CompositeFilesystem）
  const tree = new FolderTree(mounts, saves, {
    dirs: folders,
    still: a.stillAllowed ?? (() => true),
  });
  const shrink = a.shrink;
  return new Workspace({
    id: 'files',
    name: '檔案',
    filesystem: tree,
    tools: {
      ...(shrink
        ? {
            hooks: {
              beforeToolCall: (c) =>
                c.workspaceToolName === F.READ_FILE ? shrinkBigImage(tree, c.input, shrink) : undefined,
            },
          }
        : {}),
      // 刪除用 App 的（進回收筒，09 §24 ④）；Mastra 的 delete 是直接刪掉
      [F.DELETE]: { enabled: false },
      [F.AST_EDIT]: { enabled: false },
      // 圖片用 read_file 原生的媒體交給模型（之前附的、授權資料夾裡的圖片；送出前 tool-output.ts 搬到使用者訊息，技術驗證 34）：
      // 只有附件收的那幾種（svg 這類伺服器解不開的會讓整個請求被拒，技術驗證 109），其他的 read_file 只回檔案資訊；
      // PDF 不當成媒體（gemma 收不了 PDF，技術驗證 31），用 App 的 readDocument；每段 10,000 tokens（09 §24 ⑧）
      [F.READ_FILE]: { mediaTypes: [...IMAGE_MEDIA_TYPES], maxOutputTokens: READ_MAX_TOKENS } as never,
    },
  });
}
