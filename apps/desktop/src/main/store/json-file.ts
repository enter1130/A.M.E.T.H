// 設定檔的讀寫（08 §2）：沒有就用預設值；寫入先寫暫存檔再改名，寫到一半當掉也不會壞掉
// 檔案在、但讀不出來（硬碟出錯、同步軟體、手動改壞）：原檔改名留著再用預設值，之後存檔不會蓋掉它（2026-12-11）
import fs from 'node:fs';
import path from 'node:path';
import { pad2, ymd } from '@projecta/shared';

/** 讀不出來、改名留著的設定檔：file 原本的位置、kept 留著的位置 */
interface BrokenFile {
  file: string;
  kept: string;
}
const broken: BrokenFile[] = [];
/** 拿走到目前為止讀不出來的設定檔（App 啟動讀完設定後跳一次通知） */
export const takeBrokenFiles = (): BrokenFile[] => broken.splice(0);

/** 讀不出來的設定檔留著的檔名：profiles.json → profiles.壞掉-20261211-093012.json */
const keptName = (file: string, now: Date) => {
  const { dir, name, ext } = path.parse(file);
  const stamp = `${ymd(now).replaceAll('-', '')}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  return path.join(dir, `${name}.壞掉-${stamp}${ext}`);
};

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    // 改名失敗就丟錯：不然用預設值開下去，下次存檔一樣蓋掉
    const kept = keptName(file, new Date());
    fs.renameSync(file, kept);
    broken.push({ file, kept });
    return fallback;
  }
}

/** 等一下（同步；只在改名被擋時用，最多等不到 1 秒） */
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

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
