// 測試用：讓一個設定檔存不進去（單元測試、自動測試共用）
import fs from 'node:fs';

/** writeJson 的暫存檔位置先放一個同名的資料夾，寫暫存檔就失敗；正式檔不動。回傳的函式恢復 */
export function blockWrites(file: string): () => void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(tmp);
  return () => fs.rmdirSync(tmp);
}
