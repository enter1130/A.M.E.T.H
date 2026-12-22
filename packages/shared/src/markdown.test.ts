// 價格的 $ 不能被當成公式（10 §6.3，2026-11-26 使用者要求測價格）
import { describe, expect, it } from 'vitest';
import {
  isExecutable,
  localPath,
  plainText,
  protectCurrency,
  protectWindowsLinks,
  treePath,
  webLink,
} from './markdown.js';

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
    for (const bad of [
      'javascript:alert(1)',
      'file:///C:/Windows/win.ini',
      'vscode://x',
      'ms-settings:',
      '/relative',
      '#top',
      '',
      undefined,
      42,
    ])
      expect(webLink(bad)).toBeNull();
  });
});

describe('treePath（回答裡的樹裡路徑連結）', () => {
  it('/ 開頭的是（編碼過的中文解回來）；網址、Windows 路徑、// 開頭、相對路徑不是', () => {
    expect(treePath('/%E4%B8%8B%E8%BC%89/%E5%A0%B1%E5%83%B9%E5%96%AE.pdf')).toBe('/下載/報價單.pdf');
    expect(treePath('/助理的資料夾/週報.md')).toBe('/助理的資料夾/週報.md');
    expect(treePath('https://example.com/a')).toBeNull();
    expect(treePath('C:\\rba\\a.xlsx')).toBeNull();
    expect(treePath('//server/share')).toBeNull();
    expect(treePath('週報.md')).toBeNull();
    expect(treePath(undefined)).toBeNull();
  });
});

describe('localPath（回答裡的本機檔案連結）', () => {
  it('file 網址和 Windows 路徑都轉成 Windows 路徑', () => {
    expect(localPath('file:///C:/rba/%E6%AF%94%E5%B0%8D%E7%B5%90%E6%9E%9C.xlsx')).toBe('C:\\rba\\比對結果.xlsx');
    expect(localPath('C:\\Users\\me\\a b.xlsx')).toBe('C:\\Users\\me\\a b.xlsx');
    expect(localPath('D:/out/report.pdf')).toBe('D:\\out\\report.pdf');
  });
  it('網址、相對路徑、不是字串都不是本機檔案', () => {
    for (const x of ['https://example.com/a.xlsx', 'report.pdf', '/etc/passwd', 'file://server/share/a', '', undefined])
      expect(localPath(x)).toBeNull();
  });
  it('執行檔', () => {
    for (const x of ['C:\\a\\setup.exe', 'C:\\a\\run.BAT', 'C:\\a\\x.ps1', 'C:\\a\\捷徑.lnk', 'C:\\a\\x.py'])
      expect(isExecutable(x)).toBe(true);
    for (const x of ['C:\\a\\結果.xlsx', 'C:\\a\\報告.pdf', 'C:\\a\\notes.txt']) expect(isExecutable(x)).toBe(false);
  });
});

describe('protectWindowsLinks（連結直接寫 Windows 路徑）', () => {
  it('改成 file:///，反斜線和 \\_ 不會被 Markdown 吃掉；轉回路徑跟原本一樣', () => {
    const path = 'C:\\Users\\me\\projectRBA\\wikis\\_exports\\比對結果 #1.xlsx';
    const out = protectWindowsLinks(`請看 [比對結果.xlsx](${path})。`);
    const href = /\]\(<(file:[^>]+)>\)/.exec(out)![1]!;
    expect(href.startsWith('file:///C:/Users/me/projectRBA/wikis/_exports/')).toBe(true);
    expect(localPath(href)).toBe(path);
  });
  it('程式碼裡的、網址的連結不動', () => {
    const md = '`[a](C:\\x\\y.txt)` 和 [b](https://example.com)';
    expect(protectWindowsLinks(md)).toBe(md);
  });
  it('Markdown 編碼過的路徑（C:%5C…）也認得', () => {
    expect(localPath('C:%5CUsers%5Cme%5C%E5%A0%B1%E5%91%8A.pdf')).toBe('C:\\Users\\me\\報告.pdf');
  });
});

describe('plainText（側欄的回答開頭，全面檢查 06-32 從 core 的 mastra-service.test.ts 搬過來）', () => {
  it('拿掉 Markdown 符號', () => {
    expect(
      plainText(
        '11 月共有 **6 份報價單**。\n\n#### 前 3 名\n\n| 客戶 | 金額 |\n|---|---|\n| A | 1 |\n\n- 第一點：`SUMIF`\n\n```excel\n=SUM(A)\n```',
      ),
    ).toBe('11 月共有 6 份報價單。 前 3 名 客戶 金額 A 1 第一點：SUMIF');
  });

  it('公式拿掉，價格保留', () => {
    expect(plainText(String.raw`請到**設定頁面 $\rightarrow$ 模型 $\rightarrow$ 打開「看圖片」**功能。`)).toBe(
      '請到設定頁面 模型 打開「看圖片」功能。',
    );
    expect(plainText(String.raw`平均值 $$\bar{x} = \frac{1}{n}$$ 就是這樣`)).toBe('平均值 就是這樣');
    expect(plainText('總金額是 **NT$ 128,400**，運費 $60，從 $100 到 $200')).toBe(
      '總金額是 NT$ 128,400，運費 $60，從 $100 到 $200',
    );
  });
});
