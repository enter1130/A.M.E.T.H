// 本機檔案和附件：一個 Mastra Workspace（07 §3、§4.9、09 §24、技術驗證 26、33）
// 用原生的 CompositeFilesystem 把這個個人檔案的授權資料夾、這段對話的附件掛成一棵樹，模型只看到一套工具：
//   /附件         attachments/<對話ID>/fulltext/（唯讀）：附件的原始檔（圖片、PDF、Office 檔、文字類），PDF、Word、簡報另外有
//                 讀出來的文字（.txt），試算表沒有；不分大小（07 §4.9）：跟授權資料夾一樣，讀檔、搜尋、讀文件、讀表都用樹裡的路徑；
//                 附的那一則訊息裡也有（圖片、文件前面一段，技術驗證 37），之後要再看、看後面的從這裡讀
//   /下載、/文件… 授權資料夾（各掛一支 LocalFilesystem）
//   /MCP輸出      本機 MCP 程式的工作資料夾 tmp/mcp/（MCP 存的檔案，例如截圖；搬得走、複製得走，不能在裡面存檔，McpOutputFilesystem）
// Workspace 自己在系統指示加掛載清單（原生的），模型靠它知道有哪些資料夾；授權資料夾、/MCP輸出 用 Mastra 原生的 displayName 說清楚是什麼
//   （原本只寫「local」，gemma 存檔第一次常只給檔名，技術驗證 93～95）
// CSV 開頭補 BOM：授權資料夾用 CsvBomFilesystem（Mastra 自訂 filesystem 的擴充點）
// 不在任何資料夾裡的路徑：錯誤說授權資料夾在哪（FolderTree，技術驗證 88）
// 確認：寫入、修改、建資料夾先問，跟其他工具同一套 Mastra 原生的執行前確認（approval.ts，09 §21）；路徑對不到任何資料夾的不問（一定失敗）
import fs from 'node:fs';
import path from 'node:path';
import { CompositeFilesystem, LocalFilesystem, Workspace, WORKSPACE_TOOLS } from '@mastra/core/workspace';
import { attachmentKind, isTable } from '@projecta/shared';
import { SCANNED_PAGES_SHOWN, type Describe } from '@projecta/tools';

/**
 * 給模型讀的附件放在附件資料夾底下的這個資料夾（刪除對話時跟附件一起刪掉）：檔名照 readableName。
 * 名稱沿用 fulltext（2026-12-07 以前大附件的全文已經在這裡）
 */
export const READABLE_DIR = 'fulltext';
/** 附件在樹裡的位置 */
export const ATTACHMENTS_MOUNT = '/附件';
/** 本機 MCP 程式的工作資料夾（App 資料夾的 tmp/mcp）在樹裡的位置（07 §7、技術驗證 27） */
export const MCP_MOUNT = '/MCP輸出';
/** 授權資料夾不能用的名稱 */
const RESERVED = [ATTACHMENTS_MOUNT, MCP_MOUNT];

/**
 * /附件 裡給模型讀的檔名：文字類、圖片、試算表就是原始檔；PDF、Word、簡報後面加 .txt（內容是讀出來的文字，read_file、搜尋才讀得到）。
 * 試算表只用讀表讀（技術驗證 73：有文字版時模型去數文字版的行數，總筆數多 1；沒有時 4 次都用讀表、都對）。
 * PDF、Word 的文字版要留（技術驗證 74：拿掉後長文件找條號、搜尋變慢，還答錯）
 */
export const readableName = (file: string) => {
  const kind = attachmentKind(file);
  return kind === 'text' || kind === 'image' || isTable(file) ? file : `${file}.txt`;
};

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
 * 保留 /附件、/MCP輸出；路徑不能有斜線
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
 * tree：這次回答的掛載樹。路徑對不到任何資料夾（例如只給檔名 restaurants.csv）時不問：一定會失敗，
 * 不用讓使用者先按一次允許，錯誤直接回給模型改路徑（2026-12-16，技術驗證 93）。用 Mastra 原生的 getMountPathForPath 判斷，跟實際寫入同一套對法。
 * 沒有掛載樹（接回時算確認卡的等級，卡片已經跳出來了）照工具問
 */
export const workspaceToolAsk =
  (tree?: Pick<CompositeFilesystem, 'getMountPathForPath'>): Describe =>
  (toolName, args) => {
    const verb = REASONS[toolName];
    if (!verb) return undefined;
    const p = String((args as { path?: unknown } | null)?.path ?? '');
    if (tree && !tree.getMountPathForPath(p)) return undefined;
    return { level: 'confirm', reason: `${verb}「${path.posix.basename(p) || p}」` };
  };

interface WorkspaceArgs {
  /** 這個個人檔案的授權資料夾 */
  folders: readonly string[];
  /** 這段對話的附件資料夾（attachments/<對話ID>/） */
  attachmentDir: string;
  /** 本機 MCP 程式的工作資料夾（這次有 MCP 工具時才給）：裡面有東西就掛成 /MCP輸出（搬得走，不能存檔，技術驗證 27、86） */
  mcpDir?: string;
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
 * 寫 CSV 時開頭補 BOM（2026-12-15 使用者決定）：沒有的話 Excel 雙擊打開中文是亂碼。Mastra 的 write_file 沒有編碼的選項，
 * 用原生的擴充點（自訂 filesystem），寫檔、改檔都經過這裡。只補文字內容：複製（內容是 Buffer）照原樣；已經有的不重複補
 */
export class CsvBomFilesystem extends LocalFilesystem {
  /** 掛載清單裡這個資料夾的說明（技術驗證 95：原本的「local」第一次就寫對 0/5，換成這句 4/5） */
  readonly displayName = '使用者授權的資料夾，存檔放這裡';
  override writeFile(...[p, content, options]: Parameters<LocalFilesystem['writeFile']>) {
    const bom = typeof content === 'string' && /\.csv$/i.test(p) && !content.startsWith('\uFEFF');
    return super.writeFile(p, bom ? `\uFEFF${content}` : content, options);
  }
}

/** 錯誤訊息裡說授權資料夾在哪（/MCP輸出 的錯誤、不在任何資料夾裡的錯誤共用） */
const foldersNote = (folders: readonly string[]) =>
  folders.length ? `授權資料夾：${folders.join('、')}` : '目前沒有授權資料夾';

/**
 * /MCP輸出（2026-12-15，技術驗證 86）：App 的暫存資料夾（App 啟動時刪掉 7 天沒改過的檔案），模型不能在裡面存檔、改檔、建資料夾、
 * 複製或搬進來（使用者說存到不存在的 /文件，gemma 改存到這裡，還說存好了）。錯誤訊息說哪裡可以存（只刪字不加 prompt）。
 * 讀、列出、刪除照原生：搬出去（複製到授權資料夾再刪掉原檔）、複製出去都可以（技術驗證 27：Mastra 的 readOnly 連刪除也擋，搬不走）
 */
export class McpOutputFilesystem extends LocalFilesystem {
  /** 掛載清單裡的說明（原本是「local (read-write)」，看起來可以存檔；技術驗證 93、95） */
  readonly displayName = 'App 的暫存（只能搬出、不能存檔）';
  constructor(
    basePath: string,
    /** 授權資料夾在樹裡的名稱（錯誤訊息用） */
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
 * 掛載樹（Mastra 原生的 CompositeFilesystem）：路徑不在任何資料夾裡時，Mastra 的錯誤只有「No mount for path」，
 * gemma 一直換路徑試；改成說授權資料夾在哪（2026-12-15，技術驗證 88：路徑錯誤平均 2.2 → 1.4 次，不再試 /MCP輸出）。
 * 只改訊息文字：錯誤的種類、代碼照原本的（Mastra 列出「.」靠它判斷）
 */
export class FolderTree extends CompositeFilesystem<Record<string, LocalFilesystem>> {
  constructor(
    mounts: Record<string, LocalFilesystem>,
    /** 授權資料夾在樹裡的名稱 */
    private readonly folders: readonly string[],
  ) {
    super({ mounts });
  }
  private async explain<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      const hit = e instanceof Error && /^No mount for (?:path|source|dest): (.*)$/.exec(e.message);
      if (hit) e.message = `「${hit[1]}」不在授權資料夾裡。${foldersNote(this.folders)}`;
      throw e;
    }
  }
  override readFile(...a: Parameters<CompositeFilesystem['readFile']>) {
    return this.explain(() => super.readFile(...a));
  }
  override writeFile(...a: Parameters<CompositeFilesystem['writeFile']>) {
    return this.explain(() => super.writeFile(...a));
  }
  override appendFile(...a: Parameters<CompositeFilesystem['appendFile']>) {
    return this.explain(() => super.appendFile(...a));
  }
  override deleteFile(...a: Parameters<CompositeFilesystem['deleteFile']>) {
    return this.explain(() => super.deleteFile(...a));
  }
  override copyFile(...a: Parameters<CompositeFilesystem['copyFile']>) {
    return this.explain(() => super.copyFile(...a));
  }
  override moveFile(...a: Parameters<CompositeFilesystem['moveFile']>) {
    return this.explain(() => super.moveFile(...a));
  }
  override readdir(...a: Parameters<CompositeFilesystem['readdir']>) {
    return this.explain(() => super.readdir(...a));
  }
  override mkdir(...a: Parameters<CompositeFilesystem['mkdir']>) {
    return this.explain(() => super.mkdir(...a));
  }
  override rmdir(...a: Parameters<CompositeFilesystem['rmdir']>) {
    return this.explain(() => super.rmdir(...a));
  }
  override stat(...a: Parameters<CompositeFilesystem['stat']>) {
    return this.explain(() => super.stat(...a));
  }
}

/** buildWorkspace 給的 Workspace（掛載樹組成的） */
export type FilesWorkspace = NonNullable<ReturnType<typeof buildWorkspace>>;

/** 這次回答的 Workspace；沒有授權資料夾也沒有附件時回傳 undefined（不掛、不多工具） */
export function buildWorkspace(a: WorkspaceArgs) {
  // 只掛還在的資料夾：Mastra 用工具前會 init，LocalFilesystem 的 init 會把不存在的 basePath 建出來，
  // 使用者刪掉的授權資料夾會被建回來（技術驗證 26 第 5 部分）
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
  const names = Object.keys(folders);
  if (a.mcpDir && hasEntries(a.mcpDir)) mounts[MCP_MOUNT] = new McpOutputFilesystem(a.mcpDir, names);
  for (const [m, dir] of Object.entries(folders)) mounts[m] = new CsvBomFilesystem({ basePath: dir, instructions: '' });
  if (!Object.keys(mounts).length) return undefined;
  return new Workspace({
    id: 'files',
    name: '檔案',
    // 沒有沙箱，傳自己的掛載樹跟傳 mounts 一樣（Mastra 用 mounts 時也是建一個 CompositeFilesystem）
    filesystem: new FolderTree(mounts, names),
    tools: {
      // 刪除用 App 的（進回收筒，09 §24 ④）；Mastra 的 delete 是直接刪掉
      [F.DELETE]: { enabled: false },
      [F.AST_EDIT]: { enabled: false },
      // 圖片用 read_file 原生的媒體交給模型（之前附的、授權資料夾裡的圖片；送出前 tool-output.ts 搬到使用者訊息，技術驗證 34）；
      // PDF 不當成媒體（gemma 收不了 PDF，技術驗證 31），用 App 的 readDocument；每段 10,000 tokens（09 §24 ⑧）
      [F.READ_FILE]: { mediaTypes: ['image/*'], maxOutputTokens: READ_MAX_TOKENS } as never,
    },
  });
}
