// 讀出全文（附件放進 /附件，07 §4.9）：不截斷；PDF 每頁前面標頁碼
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PAGE_SCALE, readFullText, renderPdfPages } from './read.js';
import { makePdf } from './test-pdf.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'read-'));

describe('讀出全文（07 §4.9）', () => {
  it('PDF：每頁前面標「--- 第 N 頁 ---」', async () => {
    const f = path.join(tmp(), 'a.pdf');
    fs.writeFileSync(f, makePdf(['PAGE-ONE', 'PAGE-TWO']));
    const r = await readFullText(f);
    expect(r).toEqual({ ok: true, pages: 2, text: '--- 第 1 頁 ---\nPAGE-ONE\n\n--- 第 2 頁 ---\nPAGE-TWO' });
  });

  it('文字類：整份、不截斷，拿掉 BOM', async () => {
    const f = path.join(tmp(), 'a.txt');
    const body = 'y'.repeat(100_000);
    fs.writeFileSync(f, '﻿' + body);
    expect(await readFullText(f)).toEqual({ ok: true, text: body });
  });

  it('掃描的 PDF（沒有文字）、不支援的類型：讀不到的原因', async () => {
    const d = tmp();
    const empty = path.join(d, 'b.pdf');
    fs.writeFileSync(empty, makePdf(['']));
    expect(await readFullText(empty)).toMatchObject({
      ok: false,
      reason: expect.stringContaining('沒有文字'),
      scanned: true,
    });
    const docx = path.join(d, 'c.docx');
    fs.writeFileSync(docx, 'x');
    expect(await readFullText(docx)).toMatchObject({ ok: false });
  });

  it('掃描版 PDF 每頁畫成 PNG（pdf.js 畫在 @napi-rs/canvas，2 倍：612 寬的頁面畫成 1224 寬，技術驗證 39）', async () => {
    const f = path.join(tmp(), 'scan.pdf');
    fs.writeFileSync(f, makePdf(['', '']));
    const { pages, images } = await renderPdfPages(f);
    expect(pages).toBe(2);
    expect(images).toHaveLength(2);
    for (const p of images) {
      expect(Buffer.from(p.subarray(1, 4)).toString('latin1')).toBe('PNG');
      expect(Buffer.from(p).readUInt32BE(16)).toBe(612 * PAGE_SCALE);
    }
    // 只畫其中幾頁（讀文件工具）：超過的不畫
    expect((await renderPdfPages(f, { from: 2, count: 5 })).images).toHaveLength(1);
  });
});
