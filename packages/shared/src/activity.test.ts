// 電腦使用習慣的純函式（09 §16）：規則來自技術驗證 16
import { describe, expect, it } from 'vitest';
import {
  addRecent,
  blockRule,
  cleanTitle,
  compressDay,
  HABITS_HEADING,
  RECENT_HEADING,
  writeSection,
  type ActivityDay,
} from './activity.js';

/** 測試用：讀出記憶裡某一段的條列；一段＝標題那一行，到下一個空行或結尾 */
function readSection(memory: string, heading: string): string[] {
  const lines = memory.split(/\r?\n/);
  const i = lines.findIndex((l) => l.trim() === heading);
  if (i < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(i + 1)) {
    if (!l.trim()) break;
    out.push(l.replace(/^\s*-\s*/, '').trim());
  }
  return out;
}

describe('不記錄的規則（決定 ③）', () => {
  it('擋密碼管理器、無痕視窗、網路銀行；回傳是哪條規則', () => {
    expect(blockRule('1Password', '保管庫')).toBe('密碼管理器');
    expect(blockRule('msedge', 'Google - InPrivate - Microsoft Edge')).toBe('無痕視窗');
    expect(blockRule('chrome', '台灣銀行 個人網路銀行')).toBe('網路銀行');
  });
  it('不擋 token、password 這類常見英文字（技術驗證：開發時擋掉一成時間）', () => {
    expect(blockRule('Code', 'oauth-token.ts - projectA - Visual Studio Code')).toBeNull();
    expect(blockRule('msedge', 'Reset your password - GitHub')).toBeNull();
  });
  it('使用者自己加的關鍵字：程式名稱或標題含有就擋（不分大小寫）', () => {
    expect(blockRule('LINE', '家人群組', ['line'])).toBe('line');
    expect(blockRule('msedge', '12 月薪資單', ['薪資'])).toBe('薪資');
    expect(blockRule('msedge', '週報', ['薪資', ' '])).toBeNull();
  });
});

describe('統計壓小', () => {
  it('去掉瀏覽器、VS Code 標題的尾巴', () => {
    expect(cleanTitle('Google Gemini 和其他 7 個頁面 - 公司 - Microsoft Edge')).toBe('Google Gemini');
    expect(cleanTitle('mcp.ts - projectA - Visual Studio Code')).toBe('mcp.ts - projectA');
  });

  it('同一頁合併、系統視窗不算、零碎的瀏覽器分頁依網站合併', () => {
    const day: ActivityDay = {
      day: '2026-11-30',
      idleSec: 0,
      blocked: {},
      items: [
        { app: 'msedge', title: 'Google Gemini 和其他 7 個頁面 - 公司 - Microsoft Edge', sec: 200 },
        { app: 'msedge', title: 'Google Gemini 和其他 3 個頁面 - 公司 - Microsoft Edge', sec: 100 },
        { app: 'LockApp', title: '', sec: 900 },
        { app: 'Code', title: 'PowerShell tool output (sj405y) - projectA - Visual Studio Code', sec: 600 },
        ...Array.from({ length: 5 }, (_, i) => ({
          app: 'msedge',
          title: `信件 ${i} - Gmail - 公司 - Microsoft Edge`,
          sec: 40,
        })),
        { app: 'Code', title: 'a.ts - projectA - Visual Studio Code', sec: 50 },
      ],
    };
    const s = compressDay(day);
    expect(s).toContain('5 分｜msedge｜Google Gemini');
    expect(s).not.toContain('LockApp');
    expect(s).not.toContain('tool output');
    expect(s).toContain('3 分｜msedge｜Gmail的其他 5 頁');
    expect(s).toContain('各程式：msedge 8 分');
  });
});

describe('記憶裡程式維護的兩段', () => {
  const memory = '- 住在新竹\n- 偏好簡短回答';

  it('沒有這段：加在最後；其他內容不動', () => {
    const m = writeSection(memory, RECENT_HEADING, ['11/30：開發 projectA']);
    expect(m).toBe(`- 住在新竹\n- 偏好簡短回答\n\n${RECENT_HEADING}\n- 11/30：開發 projectA`);
    expect(readSection(m, RECENT_HEADING)).toEqual(['11/30：開發 projectA']);
  });

  it('已經有這段：只換這段；前後的內容都留著', () => {
    let m = writeSection(memory, HABITS_HEADING, ['常用 VS Code']);
    m = writeSection(m, RECENT_HEADING, ['11/29：寫週報']);
    m = `${m}\n\n- 使用者之後自己加的`;
    const n = writeSection(m, HABITS_HEADING, ['常用 VS Code', '用 Teams 開會']);
    expect(readSection(n, HABITS_HEADING)).toEqual(['常用 VS Code', '用 Teams 開會']);
    expect(readSection(n, RECENT_HEADING)).toEqual(['11/29：寫週報']);
    expect(n.startsWith(memory)).toBe(true);
    expect(n.endsWith('- 使用者之後自己加的')).toBe(true);
  });

  it('條列是空的：拿掉這段', () => {
    const m = writeSection(writeSection(memory, RECENT_HEADING, ['11/30：x']), RECENT_HEADING, []);
    expect(m).toBe(memory);
  });

  it('最近在做什麼：只留 3 天、同一天換掉、照日期排（跨年也對）', () => {
    let r: string[] = [];
    for (const [d, s] of [
      ['2026-11-27', 'a'],
      ['2026-11-28', 'b'],
      ['2026-11-29', 'c'],
      ['2026-11-30', 'd'],
      ['2026-11-30', 'd2'],
    ] as const)
      r = addRecent(r, d, s);
    expect(r).toEqual(['11/28：b', '11/29：c', '11/30：d2']);
    expect(addRecent(['12/30：x', '12/31：y'], '2027-01-01', 'z')).toEqual(['12/30：x', '12/31：y', '1/1：z']);
  });
});
