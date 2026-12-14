// 畫面共用的小函式

/** 路徑的最後一層（檔名或資料夾名稱）；Windows 和 macOS 的分隔符號都認 */
export const basename = (p: unknown): string => {
  const s = String(p ?? '');
  return s.split(/[\\/]/).filter(Boolean).pop() ?? s;
};

export type Obj = Record<string, unknown>;
/** 當成物件讀（不是物件就是空的） */
export const obj = (x: unknown): Obj => (x && typeof x === 'object' ? (x as Obj) : {});
