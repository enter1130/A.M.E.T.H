import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  dragTypeSupported,
  attachmentKind,
  ballPhraseCandidate,
  ballPhraseHash,
  imageMediaType,
  isTable,
  SUPPORTED_EXTS,
  unsupportedAttachment,
} from './models.js';

// 懸浮球造型的出現條件（09 §22）：輸入框先篩（整句、短、沒有附件／Skill／任務），再交給 Main 比對雜湊；其他都照常送給助理。
// 這裡不放任何真正的條件（原文只在本機的 docs/private/ball-phrases.json）
describe('ballPhraseCandidate', () => {
  it('去掉前後空白後 1～24 個字才可能是', () => {
    expect(ballPhraseCandidate('  測試用的一句\n')).toBe('測試用的一句');
    expect(ballPhraseCandidate('A.B.C.')).toBe('A.B.C.');
    expect(ballPhraseCandidate('')).toBeNull();
    expect(ballPhraseCandidate('   ')).toBeNull();
    expect(ballPhraseCandidate('x'.repeat(24))).toBe('x'.repeat(24));
    expect(ballPhraseCandidate('x'.repeat(25))).toBeNull();
  });

  it('帶了附件、Skill 或任務：照常送出', () => {
    expect(ballPhraseCandidate('測試用的一句', { attachments: 1 })).toBeNull();
    expect(ballPhraseCandidate('測試用的一句', { skill: 'summarize' })).toBeNull();
    expect(ballPhraseCandidate('測試用的一句', { task: 't1' })).toBeNull();
    expect(ballPhraseCandidate('測試用的一句', { attachments: 0 })).toBe('測試用的一句');
  });
});

describe('ballPhraseHash', () => {
  it('SHA-256（前面加 ameth-ball:），小寫十六進位；跟 scripts/skin-hash.mjs 算的一樣', async () => {
    const expected = createHash('sha256').update('ameth-ball:測試用的一句').digest('hex');
    expect(await ballPhraseHash('測試用的一句')).toBe(expected);
    expect(await ballPhraseHash('測試用的一句 ')).not.toBe(expected);
  });

  it('不分大小寫、全形半形（雜湊前 NFKC＋小寫）', async () => {
    const expected = createHash('sha256').update('ameth-ball:abc-測試').digest('hex');
    for (const t of ['abc-測試', 'ABC-測試', 'Abc-測試', 'ＡＢＣ－測試'])
      expect(await ballPhraseHash(t)).toBe(expected);
    expect(await ballPhraseHash('abd-測試')).not.toBe(expected);
  });
});

describe('支援的檔案（附件、讀文件、讀表、讀文字檔同一份清單）', () => {
  it('種類看副檔名，大小寫都可以；完整路徑也可以；不支援的是 null', () => {
    expect(attachmentKind('報價.PDF')).toBe('pdf');
    expect(attachmentKind('C:\\資料.v2\\表.xlsx')).toBe('office');
    expect(attachmentKind('/附件/1-0-筆記.md')).toBe('text');
    expect(attachmentKind('舊.doc')).toBeNull();
    expect(attachmentKind('沒有副檔名')).toBeNull();
  });
  it('圖片的格式、試算表只看同一份清單', () => {
    expect(imageMediaType('a.JPG')).toBe('image/jpeg');
    expect(imageMediaType('a.pdf')).toBeUndefined();
    expect(isTable('/附件/表.XLSX')).toBe(true);
    expect(isTable('簡報.pptx')).toBe(false);
    expect(SUPPORTED_EXTS).toContain('.webp');
  });
  it('不支援的提示列出 Office 和文字類的副檔名', () => {
    expect(unsupportedAttachment('a.exe')).toBe(
      '不支援這種檔案：a.exe（支援圖片、PDF、docx、xlsx、pptx、txt、md、csv、json、log）',
    );
  });

  it('拖著的時候只看得到類型：支援的、空的（系統不認得）當成支援；其他的不支援', () => {
    for (const t of ['image/png', 'application/pdf', 'text/csv', 'application/vnd.ms-excel', 'text/x-log', ''])
      expect(dragTypeSupported(t)).toBe(true);
    for (const t of ['application/x-msdownload', 'application/zip', 'video/mp4'])
      expect(dragTypeSupported(t)).toBe(false);
  });
});
