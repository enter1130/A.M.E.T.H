// 本機檔案和附件：一個 Mastra Workspace（07 §3、§4.9、09 §24、技術驗證 26、33）
// 用原生的 mounts 把這個個人檔案的授權資料夾、這段對話的附件掛成一棵樹，模型只看到一套工具：
//   /附件         attachments/<對話ID>/fulltext/（唯讀）：附件轉好的文字和圖片，不分大小、種類（07 §4.9）；
//                 附的那一則訊息裡也有（圖片、文件前面一段，技術驗證 37），之後要再看、看後面的從這裡讀
//   /下載、/文件… 授權資料夾（各掛一支 LocalFilesystem）
//   /MCP輸出      本機 MCP 程式的工作資料夾 tmp/mcp/（MCP 存的檔案，例如截圖；可寫，搬得走）
// Workspace 自己在系統指示加掛載清單（原生的），模型靠它知道有哪些資料夾
// 確認：Workspace 原生的 beforeToolCall hook 呼叫同一個 confirm（09 §21 的暫停 / 接回）
import fs from 'node:fs';
import path from 'node:path';
import { LocalFilesystem, Workspace, WORKSPACE_TOOLS } from '@mastra/core/workspace';
import { kindOf, PAUSED, SCANNED_PAGES_SHOWN, type Confirm, type ToolLevel } from '@projecta/tools';

/**
 * 給模型讀的附件放在附件資料夾底下的這個資料夾（刪除對話時跟附件一起刪掉）：PDF、文字類是轉好的文字，圖片是原檔。
 * 名稱沿用 fulltext（2026-12-07 以前大附件的全文已經在這裡）
 */
export const READABLE_DIR = 'fulltext';
/** 附件在樹裡的位置 */
export const ATTACHMENTS_MOUNT = '/附件';
/** 本機 MCP 程式的工作資料夾（App 資料夾的 tmp/mcp）在樹裡的位置（07 §7、技術驗證 27） */
export const MCP_MOUNT = '/MCP輸出';
/** 授權資料夾不能用的名稱 */
const RESERVED = [ATTACHMENTS_MOUNT, MCP_MOUNT];

/** /附件 裡的檔名：文字類、圖片照原本的複本檔名；PDF 後面加 .txt（內容是讀出來的文字，read_file 才會當成文字讀） */
export const readableName = (file: string) => {
  const kind = kindOf(file);
  return kind === 'text' || kind === 'image' ? file : `${file}.txt`;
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
/** 會改東西的 Workspace 工具要先問（07 §3.2；寫入照 Mastra 原生的：需確認、會覆寫，09 §24 ⑪） */
const LEVELS: Record<string, ToolLevel> = { [F.WRITE_FILE]: 'confirm', [F.EDIT_FILE]: 'confirm', [F.MKDIR]: 'confirm' };
const REASONS: Record<string, string> = { [F.WRITE_FILE]: '寫入', [F.EDIT_FILE]: '修改', [F.MKDIR]: '建立資料夾' };

export interface WorkspaceArgs {
  /** 這個個人檔案的授權資料夾 */
  folders: readonly string[];
  /** 這段對話的附件資料夾（attachments/<對話ID>/） */
  attachmentDir: string;
  /** 本機 MCP 程式的工作資料夾（這次有 MCP 工具時才給）：裡面有東西就掛成 /MCP輸出（可寫，搬得走，技術驗證 27） */
  mcpDir?: string;
  signal: AbortSignal;
  confirm: Confirm;
}

/** 資料夾存在而且裡面有東西 */
function hasEntries(dir: string): boolean {
  try {
    return fs.readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

/** buildWorkspace 給的 Workspace（mounts 組成的） */
export type FilesWorkspace = NonNullable<ReturnType<typeof buildWorkspace>>;

/** 這次回答的 Workspace；沒有授權資料夾也沒有附件時回傳 undefined（不掛、不多工具） */
export function buildWorkspace(a: WorkspaceArgs) {
  const mounts: Record<string, LocalFilesystem> = {};
  const readable = path.join(a.attachmentDir, READABLE_DIR);
  // 指示給空字串：每個資料夾不另外加字，只有 Workspace 原生的掛載清單
  if (hasEntries(readable))
    mounts[ATTACHMENTS_MOUNT] = new LocalFilesystem({ basePath: readable, readOnly: true, instructions: '' });
  if (a.mcpDir && hasEntries(a.mcpDir))
    mounts[MCP_MOUNT] = new LocalFilesystem({ basePath: a.mcpDir, instructions: '' });
  // 只掛還在的資料夾：Mastra 用工具前會 init，LocalFilesystem 的 init 會把不存在的 basePath 建出來，
  // 使用者刪掉的授權資料夾會被建回來（技術驗證 26 第 5 部分）
  const present = a.folders.filter((f) => {
    try {
      return fs.statSync(f).isDirectory();
    } catch {
      return false;
    }
  });
  for (const [m, dir] of Object.entries(folderMounts(present)))
    mounts[m] = new LocalFilesystem({ basePath: dir, instructions: '' });
  if (!Object.keys(mounts).length) return undefined;
  return new Workspace({
    id: 'files',
    name: '檔案',
    mounts,
    tools: {
      // 刪除用 App 的（進回收筒，09 §24 ④）；Mastra 的 delete 是直接刪掉
      [F.DELETE]: { enabled: false },
      [F.AST_EDIT]: { enabled: false },
      // 圖片用 read_file 原生的媒體交給模型（之前附的、授權資料夾裡的圖片；送出前 tool-output.ts 搬到使用者訊息，技術驗證 34）；
      // PDF 不當成媒體（gemma 收不了 PDF，技術驗證 31），用 App 的 readDocument；每段 10,000 tokens（09 §24 ⑧）
      [F.READ_FILE]: { mediaTypes: ['image/*'], maxOutputTokens: READ_MAX_TOKENS } as never,
      hooks: {
        beforeToolCall: async ({ toolName, workspaceToolName, input, context }) => {
          if (a.signal.aborted) return { proceed: false, output: { error: '使用者已停止' } };
          const level = LEVELS[workspaceToolName];
          if (!level) return undefined;
          const p = String((input as { path?: unknown })?.path ?? '');
          const r = await a.confirm(context, {
            toolName,
            args: input,
            level,
            reason: `${REASONS[workspaceToolName]}「${path.posix.basename(p) || p}」`,
          });
          if (!r) return { proceed: false, output: PAUSED };
          if (r.decision === 'stopped') return { proceed: false, output: { error: '使用者已停止' } };
          if (r.decision === 'deny') return { proceed: false, output: { error: '使用者拒絕了這個操作，沒有執行' } };
          return undefined;
        },
      },
    },
  });
}
