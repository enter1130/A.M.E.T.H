// 寫 JSON 檔（Main 的設定檔、Agent 的還沒存進紀錄的回答都用這一份，08 §2）：先寫暫存檔再改名，寫到一半當掉也不會壞掉
import fs from 'node:fs';
import path from 'node:path';

/** 等一下（同步；只在改名被擋時用，最多等不到 1 秒） */
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** 寫 JSON 檔：Windows 上改名被擋（防毒在掃剛寫好的檔案）時稍等再試，最後還是不行就丟錯 */
export function writeJson(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  // Windows：正式檔剛好被別的程式開著（例如防毒在掃剛寫好的檔案）時改名會失敗（EPERM、EBUSY），稍等再試
  // （2026-11-30 查到：測試偶發失敗都是這個；App 存設定檔一樣可能遇到。graceful-fs 也是這樣處理）
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (i >= 10 || (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES')) throw e;
      pause(20 * (i + 1));
    }
  }
}
