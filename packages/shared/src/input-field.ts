// MCP 伺服器要你填的欄位（技術驗證 45）：填的值合不合伺服器給的條件。
// 卡片（填錯時欄位下面說哪裡不合、不能送出）和 Agent（轉成給伺服器的答案）用同一份規則
import type { InputField } from './events.js';

/** 填的值照欄位型別轉好的結果：沒填、填對了（value）、不合（problem：給使用者看的一句） */
export type FieldRead = { empty: true } | { value: string | number | boolean } | { problem: string };

/** 範圍的說法：兩邊都有「要在 1～10 之間」「要在 2～8 個字之間」，只有一邊「不能少於 1」「不能超過 8 個字」 */
function outOf(n: number, min: number | undefined, max: number | undefined, unit: string): string | null {
  const low = min !== undefined && n < min;
  const high = max !== undefined && n > max;
  if (!low && !high) return null;
  if (min !== undefined && max !== undefined) return `要在 ${min}～${max} ${unit}之間`;
  return low ? `不能少於 ${min} ${unit}`.trimEnd() : `不能超過 ${max} ${unit}`.trimEnd();
}

export function readField(f: InputField, v: unknown): FieldRead {
  // 只打空白算沒填
  if (v === undefined || v === null || (typeof v === 'string' && !v.trim())) return { empty: true };
  if (f.type === 'boolean') return typeof v === 'boolean' ? { value: v } : { problem: '要選是或否' };
  if (f.type === 'number' || f.type === 'integer') {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n)) return { problem: '要填數字' };
    if (f.type === 'integer' && !Number.isInteger(n)) return { problem: '要填整數' };
    const range = outOf(n, f.minimum, f.maximum, '');
    return range ? { problem: range } : { value: n };
  }
  const s = String(v);
  if (f.options && !f.options.some((o) => o.value === s)) return { problem: '請從選項裡選' };
  const length = outOf(s.length, f.minLength, f.maxLength, '個字');
  return length ? { problem: length } : { value: s };
}
