// 設定檔的讀寫（08 §2）：沒有就用預設值；寫入用 shared 的 writeJson（先寫暫存檔再改名，寫到一半當掉也不會壞掉）
// 檔案在、但讀不出來（硬碟出錯、同步軟體、手動改壞）：原檔改名留著再用預設值，之後存檔不會蓋掉它（2026-12-11）
// 讀得出來、但最外層不是這個檔該有的樣子（例如內容是 null、少了那個清單）也算讀不出來：不然 App 一開就出錯、開不起來
import fs from 'node:fs';
import path from 'node:path';
import { pad2, ymd } from '@projecta/shared';
import { writeJson } from '@projecta/shared/node';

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

/** 最外層是物件（不是 null、陣列） */
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** 最外層是物件、裡面有 key 這個清單：{ "profiles": [...] } */
export const hasList = (key: string) => (v: unknown) => isRecord(v) && Array.isArray(v[key]);

/** shape：這個檔最外層該有的樣子（只看最外層，裡面每一筆由各自的 store 處理） */
export function readJson<T>(file: string, fallback: T, shape: (v: unknown) => boolean): T {
  try {
    const v: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!shape(v)) throw new Error('設定檔的內容不是該有的樣子');
    return v as T;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return fallback;
    // 改名失敗就丟錯：不然用預設值開下去，下次存檔一樣蓋掉
    const kept = keptName(file, new Date());
    fs.renameSync(file, kept);
    broken.push({ file, kept });
    return fallback;
  }
}

let saveFailed: (file: string) => void = () => {};
/** 已經發生的事存不進去時通知誰（App 啟動時接到日誌） */
export const onSaveFailed = (f: (file: string) => void): void => void (saveFailed = f);

/**
 * 一個設定檔：記憶體裡的內容和硬碟上的一起改，只有兩種改法（2026-12-23：原本先改記憶體再寫檔，寫不進去時
 * 畫面說沒改成、實際上已經照新的做，下次存別的又一起寫進去）
 * - edit：使用者改的。做到一半不行、存不進去就整個不算，丟出原因給畫面顯示
 * - record：已經發生的事（提醒到點、執行的結果、視窗的位置）。存不進去也算數，記一筆，下次存檔一起寫
 */
export class JsonFile<T extends object> {
  constructor(
    private readonly file: string,
    public data: T,
  ) {}

  edit<R>(change: (data: T) => R): R {
    const before = structuredClone(this.data);
    try {
      const r = change(this.data);
      writeJson(this.file, this.data);
      return r;
    } catch (e) {
      this.data = before;
      throw e;
    }
  }

  record(change: (data: T) => void): void {
    change(this.data);
    try {
      writeJson(this.file, this.data);
    } catch {
      saveFailed(this.file);
    }
  }
}
