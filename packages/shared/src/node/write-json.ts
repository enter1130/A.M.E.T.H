// 寫 JSON 檔（Main 的設定檔、Agent 的還沒存進紀錄的回答都用這一份，08 §2）：先寫暫存檔再改名，寫到一半當掉也不會壞掉
import fs from 'node:fs';
import path from 'node:path';

/** 等一下（同步；只在改名被擋時用，最多等不到 1 秒） */
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** 存不進去的原因，給使用者看的：不帶系統的英文訊息和路徑（原本的錯誤在 cause） */
const failText = (code: string | undefined): string =>
  code === 'ENOSPC' ? '存不進去，磁碟空間不夠' : '存不進去，檔案可能正被別的程式使用，或沒有寫入的權限';

/** 寫 JSON 檔：Windows 上改名被擋（防毒在掃剛寫好的檔案）時稍等再試，最後還是不行就丟錯（正式檔不變） */
export function writeJson(file: string, data: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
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
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* 暫存檔刪不掉：下次存檔會蓋掉 */
    }
    throw new Error(failText((e as NodeJS.ErrnoException).code), { cause: e });
  }
}
