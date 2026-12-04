// 大附件讓模型自己讀（07 §4.9、技術驗證 25；跟 projectChat 同一個做法）：
// 超過 30,000 字的附件不附內容，只放標記；全文存在 attachments/<對話ID>/fulltext/，
// 這段對話的回答掛一個唯讀的 Mastra Workspace（原生的 LocalFilesystem），模型用內建的讀檔、grep 工具自己找
import fs from 'node:fs';
import path from 'node:path';
import { LocalFilesystem, Workspace, WORKSPACE_TOOLS } from '@mastra/core/workspace';
import { TEXT_EXTS } from '@projecta/tools';

/** 全文放在附件資料夾底下的這個資料夾（刪除對話時跟附件一起刪掉） */
export const FULLTEXT_DIR = 'fulltext';

/** 給模型看的檔名：文字類照原本的複本檔名；PDF 後面加 .txt（內容是讀出來的文字，讀檔工具才不會把它當成 PDF） */
export const fullTextName = (file: string) =>
  TEXT_EXTS.includes(path.extname(file).toLowerCase()) ? file : `${file}.txt`;

/**
 * 大附件標記的說明。「行號不是條號、頁碼」那句：projectChat 技術驗證 8，沒有這句時問「第 87 條」會讀成第 87 行
 */
export const largeNote = (chars: number, pages: number | undefined, name: string) =>
  `內容太長（${chars.toLocaleString('en-US')} 字${pages ? `、${pages} 頁` : ''}），沒有附上全文；全文在 ${name}，用讀檔、搜尋的工具讀需要的部分；` +
  '要找第幾條、第幾頁，先用搜尋找到那一行（讀檔工具的行號不是文件裡的條號、頁碼）';

/** 開給模型的工具：只有讀的 */
export const ATTACHMENT_TOOLS = [
  WORKSPACE_TOOLS.FILESYSTEM.READ_FILE,
  WORKSPACE_TOOLS.FILESYSTEM.GREP,
  WORKSPACE_TOOLS.FILESYSTEM.LIST_FILES,
  WORKSPACE_TOOLS.FILESYSTEM.FILE_STAT,
] as const;

/**
 * 這段對話的附件 Workspace：附過大附件（fulltext 資料夾有檔案）才有，沒有回傳 undefined（不掛、不多工具）。
 * 唯讀、只能讀這個資料夾（LocalFilesystem 預設 contained）；指示給空字串，不在系統指示加字（前綴快取，spikes/23）
 */
export function attachmentWorkspace(attachmentDir: string): Workspace | undefined {
  const dir = path.join(attachmentDir, FULLTEXT_DIR);
  let has = false;
  try {
    has = fs.readdirSync(dir).length > 0;
  } catch {
    return undefined;
  }
  if (!has) return undefined;
  return new Workspace({
    id: 'attachments',
    name: '附件',
    filesystem: new LocalFilesystem({ basePath: dir, readOnly: true, instructions: '' }),
    tools: { enabled: false, ...Object.fromEntries(ATTACHMENT_TOOLS.map((t) => [t, { enabled: true }])) },
  });
}
