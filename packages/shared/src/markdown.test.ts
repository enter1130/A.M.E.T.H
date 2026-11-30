// 價格的 $ 不能被當成公式（10 §6.3，2026-11-26 使用者要求測價格）
import { describe, expect, it } from 'vitest';
import { protectCurrency, webLink } from './markdown.js';

describe('protectCurrency', () => {
  it('價格的 $ 跳脫', () => {
    expect(protectCurrency('從 $100 到 $200')).toBe('從 \\$100 到 \\$200');
    expect(protectCurrency('總共 $1,250.50 元')).toBe('總共 \\$1,250.50 元');
    expect(protectCurrency('總金額是 NT$ 128,400。')).toBe('總金額是 NT\\$ 128,400。');
    expect(protectCurrency('US$30、HK$5')).toBe('US\\$30、HK\\$5');
    expect(protectCurrency('$5')).toBe('\\$5');
  });

  it('公式不動：箭頭、上標、分數、$$ 區塊', () => {
    for (const s of [
      '設定頁面 $\\rightarrow$ 模型',
      '面積是 $x^2$',
      '$$\n\\frac{a}{b}\n$$',
      '$a + b = c$',
      '已經轉義的 \\$100',
    ])
      expect(protectCurrency(s)).toBe(s);
  });

  it('程式碼裡的不動', () => {
    expect(protectCurrency('用 `echo $100` 看看')).toBe('用 `echo $100` 看看');
    expect(protectCurrency('```sh\nprice=$100\n```')).toBe('```sh\nprice=$100\n```');
  });

  it('價格和公式在同一段', () => {
    expect(protectCurrency('價格 NT$ 1,000，下一步 $\\rightarrow$ 結帳，運費 $60')).toBe(
      '價格 NT\\$ 1,000，下一步 $\\rightarrow$ 結帳，運費 \\$60',
    );
  });
});

describe('webLink', () => {
  it('只接受 http/https', () => {
    expect(webLink('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(webLink(' http://example.com ')).toBe('http://example.com/');
  });
  it('其他協定、相對路徑、不是字串都不開', () => {
    for (const bad of ['javascript:alert(1)', 'file:///C:/Windows/win.ini', 'vscode://x', 'ms-settings:', '/relative', '#top', '', undefined, 42])
      expect(webLink(bad)).toBeNull();
  });
});
