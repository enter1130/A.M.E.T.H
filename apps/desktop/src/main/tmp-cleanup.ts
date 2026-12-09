// 暫存資料夾定期清理，保留 7 天：tmp/mcp（2026-12-07 使用者決定：整個都算暫存）、tmp/paste（貼上的圖片）
// App 啟動時、Agent 和 MCP 程式啟動前呼叫一次；Agent 重啟時不清，對話進行到一半不會被刪。
// tmp/mcp：每次 MCP 工具執行都會比對工作資料夾（技術驗證 29），不清的話檔案越多越慢
import fs from 'node:fs';
import path from 'node:path';

export const MCP_TMP_KEEP_DAYS = 7;
export const DAY_MS = 24 * 60 * 60_000;

/**
 * 刪掉 dir 底下超過 maxAgeMs 沒改過的檔案（含點開頭的資料夾），再刪掉一樣舊的空資料夾；
 * 第一層（每個伺服器的工作資料夾）保留。刪不掉的（被鎖住、沒權限）跳過，不影響其他。回傳刪了幾個檔案
 */
export async function cleanOldFiles(dir: string, maxAgeMs: number, now = Date.now()): Promise<number> {
  let entries: fs.Dirent[];
  try {
    entries = await fs.promises.readdir(dir, { recursive: true, withFileTypes: true });
  } catch {
    return 0; // 資料夾還不存在
  }
  const old = async (p: string) => now - (await fs.promises.lstat(p)).mtimeMs > maxAgeMs;
  // 資料夾先記下刪檔案前的時間：刪了裡面的檔案，資料夾的修改時間會變成現在
  const oldDirs: string[] = [];
  for (const e of entries) {
    const full = path.join(e.parentPath, e.name);
    if (!e.isDirectory() || path.dirname(full) === dir) continue;
    try {
      if (await old(full)) oldDirs.push(full);
    } catch {
      /* 剛被刪掉 */
    }
  }
  let removed = 0;
  for (const e of entries) {
    if (!e.isFile()) continue; // 捷徑（symlink、junction）不跟進去、也不刪
    const full = path.join(e.parentPath, e.name);
    try {
      if (!(await old(full))) continue;
      await fs.promises.rm(full);
      removed++;
    } catch {
      /* 被鎖住、沒權限、剛被刪掉：跳過 */
    }
  }
  // 從最深的開始，空的才刪（rmdir 遇到有東西的會失敗，跳過）
  for (const d of oldDirs.sort((a, b) => b.length - a.length))
    try {
      await fs.promises.rmdir(d);
    } catch {
      /* 還有東西 */
    }
  return removed;
}
