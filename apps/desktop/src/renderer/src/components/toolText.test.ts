// 點開步驟看到的結果（04 §7 規則 6）：工具結果只在這裡截
import { describe, expect, it } from 'vitest';
import { stepResult } from './toolText';

describe('stepResult', () => {
  it('沒有結果回 null；短的照原樣', () => {
    expect(stepResult('x', undefined)).toBeNull();
    expect(stepResult('x', 'ok')).toEqual({ text: 'ok' });
  });

  it('長文字截在 5,000 字，說明原本多長', () => {
    const r = stepResult('x', 'a'.repeat(6000));
    expect(r?.text).toHaveLength(5000);
    expect(r?.cut).toBe('已截斷：只顯示前 5,000 字（共 6,000 字）');
  });

  it('很多筆短資料（每一筆都不長）也截得到', () => {
    const r = stepResult('list', { files: Array.from({ length: 2000 }, (_, i) => `f${i}.txt`) });
    expect(r?.text).toHaveLength(5000);
    expect(r?.cut).toMatch(/^已截斷：只顯示前 5,000 字（共 [\d,]+ 字）$/);
  });

  it('讀文件只顯示內容本身', () => {
    expect(stepResult('readDocument', { content: '第一頁', page: 1 })).toEqual({ text: '第一頁' });
  });
});
