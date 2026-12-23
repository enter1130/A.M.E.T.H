// 路徑檢查（docs/07 §3.3）：Main 用（加入資料夾、刪除時移到資源回收筒、用其他程式打開）。
// Agent 的檔案工具不經過這裡：授權資料夾掛進 Mastra Workspace，路徑由 Workspace 原生的 resolveAbsolutePath 限制在裡面（09 §24）
// 規則：先轉成真正的位置（捷徑、連結、8.3 短檔名都展開），再檢查在不在白名單裡、是不是禁止的地方
import fs from 'node:fs';
import path from 'node:path';
import { movedText } from '../util.js';

const WIN = process.platform === 'win32';
const CASE_INSENSITIVE = WIN || process.platform === 'darwin';

type PathCheck = { ok: true; real: string } | { ok: false; reason: string };

/** 傳到 Main 的路徑（使用者選的、助理刪除的檔案）：接受正斜線；一定要是完整路徑 */
export function normalizeInput(p: string): string | null {
  if (typeof p !== 'string' || !p.trim()) return null;
  let s = p.trim().replace(/^["']|["']$/g, '');
  if (WIN) s = s.replace(/\//g, '\\');
  if (!path.isAbsolute(s)) return null;
  return path.resolve(s);
}

/**
 * 轉成真正的位置。路徑還不存在（例如要寫的新檔案）時：找到最深一層存在的上層，展開它，再接上後面的部分。
 */
export function realPathDeep(p: string): string {
  const abs = path.resolve(p);
  const rest: string[] = [];
  let cur = abs;
  for (;;) {
    try {
      const real = fs.realpathSync.native(cur);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(cur);
      if (parent === cur) return abs;
      rest.push(path.basename(cur));
      cur = parent;
    }
  }
}

const norm = (p: string) => {
  const s = path.resolve(p).replace(/[\\/]+$/, '') || path.parse(p).root;
  return CASE_INSENSITIVE ? s.toLowerCase() : s;
};

/** child 是不是 parent 本身或在它裡面（「C:\Docs2」不算在「C:\Docs」裡） */
export function isInside(child: string, parent: string): boolean {
  const c = norm(child);
  const p = norm(parent);
  if (c === p) return true;
  const rel = path.relative(p, c);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** 系統資料夾（不能授權、也不能碰） */
function systemFolders(): string[] {
  if (WIN) {
    const env = process.env;
    return [
      env.SystemRoot || 'C:\\Windows',
      env.ProgramFiles || 'C:\\Program Files',
      env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      env.ProgramData || 'C:\\ProgramData',
    ];
  }
  if (process.platform === 'darwin')
    return ['/System', '/Library', '/usr', '/bin', '/sbin', '/etc', '/private', '/var', '/Applications'];
  return ['/usr', '/bin', '/sbin', '/etc', '/boot', '/proc', '/sys', '/dev', '/var', '/lib', '/lib64'];
}

const isDriveRoot = (p: string) => norm(p) === norm(path.parse(path.resolve(p)).root);

/**
 * 禁止的地方：整個磁碟、系統資料夾、App 自己的資料夾（裡面有加密的 Key 和對話紀錄），
 * 以及包含 App 自己資料夾的上層（例如家目錄）：授權資料夾整個掛進 Workspace 交給助理，
 * Mastra 沒有排除子資料夾的選項（07 §3.3、09 §24 決定 ①、技術驗證 26）。助理的資料夾（files/）不算 App 自己的資料夾
 */
function forbiddenReason(real: string, appDataDir: string, name = path.basename(real) || real): string | null {
  if (isDriveRoot(real)) return `${real} 是整個磁碟，不能授權，請選裡面的資料夾`;
  for (const s of systemFolders()) if (isInside(real, s)) return `「${name}」是系統資料夾，不能使用`;
  if (appDataDir) {
    const app = realPathDeep(appDataDir);
    if (isInside(real, app) && !isInside(real, realPathDeep(assistantFilesRoot(appDataDir))))
      return `「${name}」是 App 自己的資料夾，不能使用`;
    if (isInside(app, real)) return `「${name}」裡面有 App 自己的資料夾，不能授權，請選裡面的資料夾`;
  }
  return null;
}

/**
 * 本機 MCP 程式的工作資料夾（07 §7、技術驗證 27）：App 資料夾的 tmp/mcp/<前綴>，像 .claude 的暫存資料夾。
 * MCP 自己存的檔案（例如截圖）放這裡，不放進 App 的程式資料夾；整個 tmp/mcp 掛進 Workspace 的 /MCP輸出
 */
export const mcpWorkDir = (appDataDir: string) => path.join(appDataDir, 'tmp', 'mcp');

/** 對話 ID 的格式（Main 產生的）：拿來當資料夾名稱前先檢查，避免 ../ 之類 */
export const THREAD_ID_RE = /^thread-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * 所有個人檔案的助理的資料夾放在 App 資料夾的 files/（UI-34）：每個個人檔案一個 files/<個人檔案 ID>。
 * 裡面只有助理存的檔案，不算「App 自己的資料夾」（那裡的 Key 和對話紀錄才要擋）；不能另外授權（本來就可以用）
 */
export const assistantFilesRoot = (appDataDir: string) => path.join(appDataDir, 'files');

/** 所有對話的附件資料夾（07 §4.7）：App 資料夾的 attachments/ */
export const attachmentsRoot = (appDataDir: string) => path.join(appDataDir, 'attachments');

/** 一段對話的附件資料夾 attachments/<對話ID>/：使用者的附件（Main 複製進來）、MCP 工具的圖（Agent 存）、/附件 掛的 fulltext/ 都在這裡 */
export const attachmentsDir = (appDataDir: string, threadId: string) => {
  if (!THREAD_ID_RE.test(threadId)) throw new Error('對話 ID 不正確');
  return path.join(attachmentsRoot(appDataDir), threadId);
};

/** 貼上的圖片（Ctrl+V 的截圖，2026-12-08）：先存成 PNG 放這裡，送出時照一般附件複製進那個對話的附件資料夾；7 天後清掉 */
export const pasteDir = (appDataDir: string) => path.join(appDataDir, 'tmp', 'paste');

/**
 * Main 要動某個路徑前的檢查（用其他程式打開；移到資源回收筒再加 checkTrash）。原因畫面和助理的刪除工具都會看到：
 * 只寫名稱，不寫電腦上的完整路徑（給模型的不放使用者名稱這類，全面檢查 01-6）
 */
export function checkAccess(input: string, whitelist: readonly string[], appDataDir: string): PathCheck {
  const p = normalizeInput(input);
  if (!p) return { ok: false, reason: '路徑要是完整路徑，例如 C:\\Users\\me\\Documents\\報價單.pdf' };
  const real = realPathDeep(p);
  const bad = forbiddenReason(real, appDataDir);
  if (bad) return { ok: false, reason: bad };
  if (!whitelist.some((w) => isInside(real, realPathDeep(w))))
    return { ok: false, reason: `「${path.basename(real) || real}」不在授權資料夾裡` };
  return { ok: true, real };
}

/** 移到資源回收筒前的檢查：授權資料夾本身不能刪，只能刪它裡面的（跟 Agent 的刪除工具同一條規則，07 §3.3） */
export function checkTrash(input: string, whitelist: readonly string[], appDataDir: string): PathCheck {
  const r = checkAccess(input, whitelist, appDataDir);
  if (r.ok && whitelist.some((w) => norm(realPathDeep(w)) === norm(r.real)))
    return { ok: false, reason: `「${path.basename(r.real)}」是資料夾本身，不能刪除，只能刪它裡面的` };
  return r;
}

/** 設定頁「加入資料夾…」的檢查（07 §7.5） */
export function checkFolderToAdd(folder: string, whitelist: readonly string[], appDataDir: string): PathCheck {
  const p = normalizeInput(folder);
  if (!p) return { ok: false, reason: '請選一個資料夾' };
  let st: fs.Stats;
  try {
    st = fs.statSync(p);
  } catch {
    return { ok: false, reason: movedText('資料夾') };
  }
  if (!st.isDirectory()) return { ok: false, reason: '請選資料夾，不是檔案' };
  const real = realPathDeep(p);
  const name = path.basename(real) || real;
  if (appDataDir && isInside(real, realPathDeep(assistantFilesRoot(appDataDir))))
    return { ok: false, reason: `「${name}」是助理的資料夾，不用另外授權` };
  const bad = forbiddenReason(real, appDataDir, name);
  if (bad) return { ok: false, reason: bad };
  const parent = whitelist.find((w) => isInside(real, realPathDeep(w)));
  if (parent) return { ok: false, reason: `「${name}」已經包含在「${path.basename(parent) || parent}」裡` };
  // 反過來：要加的是已授權資料夾的上層（全面檢查 08E-34）。兩個都留著會重疊，請先移除裡面那個
  const child = whitelist.find((w) => isInside(realPathDeep(w), real));
  if (child) {
    const c = path.basename(child) || child;
    return { ok: false, reason: `「${name}」裡面已經有授權的「${c}」，請先移除「${c}」再加` };
  }
  return { ok: true, real };
}
