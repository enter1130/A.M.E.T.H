// 讀出全文（附件放進 /附件，07 §4.9）：不截斷；PDF 每頁前面標頁碼
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ATTACHMENT_MAX_FILE_BYTES } from '@projecta/shared';
import { PAGE_SCALE, readFullText, readPages, renderPdfPages } from './read.js';
import { readTable } from './table.js';
import { makePdf } from '@projecta/shared/node';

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
    const doc = path.join(d, 'c.doc');
    fs.writeFileSync(doc, 'x');
    expect(await readFullText(doc)).toMatchObject({ ok: false, reason: expect.stringContaining('只能讀') });
    const broken = path.join(d, 'c.docx');
    fs.writeFileSync(broken, 'x');
    expect(await readFullText(broken)).toEqual({ ok: false, reason: '檔案損壞、有密碼或格式不正確' });
  });

  describe('Office 檔轉成 Markdown（技術驗證 59）', () => {
    // 測試檔用 officeparser 從 Markdown 產生（--- 分成兩張投影片、兩個工作表）
    const make = async (ext: 'docx' | 'xlsx' | 'pptx') => {
      const d = tmp();
      const md = path.join(d, 'src.md');
      fs.writeFileSync(md, '# 報價單\n\n| 品名 | 小計 |\n| --- | --- |\n| 真空幫浦 | 170000 |\n\n---\n\n交期 45 天\n');
      const { convert } = await import('officeparser');
      const f = path.join(d, `報價單.${ext}`);
      fs.writeFileSync(f, Buffer.from((await convert(md, ext)).value as unknown as Uint8Array));
      return f;
    };

    it('docx：整份一頁，表格是 Markdown 表格，開頭沒有作者等資料', async () => {
      const r = await readFullText(await make('docx'));
      expect(r).toMatchObject({ ok: true, pages: 1 });
      const text = (r as { text: string }).text;
      expect(text.startsWith('--- 第 1 頁 ---\n# 報價單')).toBe(true);
      expect(text).toContain('| 真空幫浦 | 170000 |');
      expect(text).toContain('交期 45 天');
    });

    it('xlsx：一個工作表一頁，前面標工作表名稱', async () => {
      const r = await readFullText(await make('xlsx'));
      expect(r).toMatchObject({ ok: true, pages: 2 });
      const text = (r as { text: string }).text;
      expect(text).toMatch(/--- 第 1 頁 ---\n## 工作表：.+\n\n\| 品名 \| 小計 \|/);
      expect(text).toContain('| 真空幫浦 | 170000 |');
      expect(text).toMatch(/--- 第 2 頁 ---\n## 工作表：/);
    });

    it('pptx：一張投影片一頁，第一張沒有被當成開頭的資料拿掉', async () => {
      const r = await readFullText(await make('pptx'));
      expect(r).toMatchObject({ ok: true, pages: 2 });
      const text = (r as { text: string }).text;
      expect(text).toMatch(/^--- 第 1 頁 ---\n.*報價單/);
      expect(text).toContain('| 真空幫浦 | 170000 |');
      expect(text).toMatch(/--- 第 2 頁 ---\n[\s\S]*交期 45 天/);
      expect(text).not.toMatch(/author|created:/);
    });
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

describe('檔案太大（上限跟附件同一個）', () => {
  it('讀文件、讀全文、讀表同一個檢查、同一句原因', async () => {
    const d = tmp();
    const reason = '檔案太大（20.0 MB），最多 20 MB';
    for (const name of ['大.pdf', '大.xlsx']) {
      // 稀疏檔：大小超過上限，不用真的寫 20 MB
      const f = path.join(d, name);
      fs.writeFileSync(f, '');
      fs.truncateSync(f, ATTACHMENT_MAX_FILE_BYTES + 1);
      expect(await readFullText(f)).toEqual({ ok: false, reason });
      expect(await readPages(f)).toEqual({ ok: false, reason });
    }
    await expect(readTable(path.join(d, '大.xlsx'))).rejects.toThrow(reason);
  });
});
