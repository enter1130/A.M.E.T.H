// 測試用的 Office 檔（docx、xlsx、pptx）：用 officeparser 從 Markdown 產生（--- 分成兩張投影片、兩個工作表；技術驗證 59）。
// 讀文件、讀表、附件的單元測試和 --selftest 共用（全面檢查 06-13）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export async function makeOffice(md: string, ext: 'docx' | 'xlsx' | 'pptx'): Promise<Buffer> {
  const { convert } = await import('officeparser');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-'));
  try {
    const src = path.join(dir, 'src.md');
    fs.writeFileSync(src, md);
    return Buffer.from((await convert(src, ext)).value as unknown as Uint8Array);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
