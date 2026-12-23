// 各處共用的小函式（畫面、Main、Agent、工具都用這一份）

/** 錯誤訊息的文字（Error 的 message；其他的轉成字串） */
export const errText = (e: unknown): string => String((e as Error)?.message ?? e);

/**
 * 使用者看得懂、改一下就可以的錯誤（例如「還沒設定 LLM」「名稱重複」），畫面直接顯示 message；日誌不記成出錯。
 * 跨程序時 IPC 錯誤碼是 'rejected'，收到的那一邊再轉回 UserError（Main、Agent 兩個方向一樣，03 §3）
 */
export class UserError extends Error {}

/** 中文接英文時中間空一格（「的 Skill」「讀不到 Skill」），接中文不空 */
export const zhJoin = (zh: string, word: string): string => `${zh}${/^[A-Za-z0-9]/.test(word) ? ' ' : ''}${word}`;

/** 要用的東西不在了（別的視窗刪掉、清單還沒更新）：整個 App 同一句（10 §9） */
export const goneText = (what: string): string => `找不到${zhJoin('這個', what)}，可能已經刪除了`;
/** 檔案、資料夾可能是在 App 外面搬走的 */
export const movedText = (what: '檔案' | '資料夾'): string => `找不到這個${what}，可能已經搬走或刪除了`;

/** 補成兩位數 */
export const pad2 = (n: number): string => String(n).padStart(2, '0');
/** 本機時間的日期：2026-12-11 */
export const ymd = (d: Date): string => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;

/** 星期幾的中文（Date.getDay() 當索引：0 是星期日） */
export const WEEK_NAMES = '日一二三四五六';
/** 介面上星期的順序：星期一排在最前面 */
export const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
