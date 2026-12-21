import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  dragTypeSupported,
  attachmentCopyName,
  attachmentKind,
  attachmentShownName,
  attachmentTooBig,
  extsText,
  firstTitle,
  mbText,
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
  it('不支援的提示只寫檔名（不列支援清單）', () => {
    expect(unsupportedAttachment('a.exe')).toBe('不支援這種檔案：a.exe');
  });

  it('拖著的時候只看得到類型：支援的、空的（系統不認得）當成支援；其他的不支援', () => {
    for (const t of ['image/png', 'application/pdf', 'text/csv', 'application/vnd.ms-excel', 'text/x-log', ''])
      expect(dragTypeSupported(t)).toBe(true);
    for (const t of ['application/x-msdownload', 'application/zip', 'video/mp4'])
      expect(dragTypeSupported(t)).toBe(false);
  });
});

describe('附件檔名、副檔名、大小的寫法只有一份', () => {
  it('複本的檔名還原成使用者附的：拿掉時間、序號，讀出文字加的 .txt', () => {
    expect(attachmentShownName(attachmentCopyName(1700000000000, 2, '報價:單.pdf') + '.txt')).toBe('報價_單.pdf');
    expect(attachmentShownName(attachmentCopyName(1, 0, '簡報.pptx') + '.txt')).toBe('簡報.pptx');
    // 本來就是 .txt、試算表、圖片：沒有另外加 .txt
    expect(attachmentShownName(attachmentCopyName(1, 0, '筆記.txt'))).toBe('筆記.txt');
    expect(attachmentShownName(attachmentCopyName(1, 0, '表.xlsx'))).toBe('表.xlsx');
    expect(attachmentShownName(attachmentCopyName(1, 0, 'a.csv.txt'))).toBe('a.csv.txt');
  });
  it('新對話的暫用標題：畫面、側欄同一個（40 字、空白縮成一個；沒打字用附件名稱）', () => {
    expect(firstTitle('  第一行\n\n第二行  ')).toBe('第一行 第二行');
    expect(firstTitle('', ['a.pdf', 'b.png'])).toBe('a.pdf、b.png');
    expect(firstTitle('字'.repeat(50))).toHaveLength(40);
  });
  it('副檔名清單、MB 進位', () => {
    expect(extsText('text')).toBe('txt、md、csv、json、log');
    expect(extsText('office')).toBe('docx、xlsx、pptx');
    expect(mbText(20 * 1024 * 1024)).toBe('20 MB');
    expect(mbText(20 * 1024 * 1024 + 1)).toBe('20.1 MB');
  });
  it('附件太大（選的時候、送出時同一句，全面檢查 08E-25）：圖片 5 MB、其他 20 MB；剛好上限不算；不支援的不管', () => {
    const MB = 1024 * 1024;
    expect(attachmentTooBig('a.png', 5 * MB)).toBeUndefined();
    expect(attachmentTooBig('a.png', 5 * MB + 1)).toBe('「a.png」太大（5.1 MB），圖片最多 5 MB');
    expect(attachmentTooBig('a.pdf', 20 * MB + 1)).toBe('「a.pdf」太大（20.1 MB），這種檔案最多 20 MB');
    expect(attachmentTooBig('a.exe', 99 * MB)).toBeUndefined();
  });
});
