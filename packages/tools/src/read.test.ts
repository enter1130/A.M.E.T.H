// 讀出全文（附件放進 /附件，07 §4.9）：不截斷；PDF 每頁前面標頁碼
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAX_CHARS, PAGE_SCALE, readFullText, readText, renderPdfPages } from './read.js';

/** 做一個最小的 PDF：每頁一行英文字（Helvetica，不用內嵌字型） */
function makePdf(pages: string[]): Buffer {
  const objs: string[] = [];
  const n = pages.length;
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${n} >>`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  pages.forEach((t, i) => {
    const stream = `BT /F1 18 Tf 72 720 Td (${t}) Tj ET`;
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
    );
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'read-'));

describe('讀出全文（07 §4.9）', () => {
  it('PDF：每頁前面標「--- 第 N 頁 ---」', async () => {
    const f = path.join(tmp(), 'a.pdf');
    fs.writeFileSync(f, makePdf(['PAGE-ONE', 'PAGE-TWO']));
    const r = await readFullText(f);
    expect(r).toEqual({ ok: true, pages: 2, text: '--- 第 1 頁 ---\nPAGE-ONE\n\n--- 第 2 頁 ---\nPAGE-TWO' });
  });

  it('文字類：整份、不截斷，拿掉 BOM；截斷的 readText 照舊', async () => {
    const f = path.join(tmp(), 'a.txt');
    const body = 'y'.repeat(MAX_CHARS + 10);
    fs.writeFileSync(f, '﻿' + body);
    expect(await readFullText(f)).toEqual({ ok: true, text: body });
    const cut = await readText(f);
    expect(cut.ok && cut.truncated).toEqual({ originalLength: MAX_CHARS + 10 });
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
