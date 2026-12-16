// 計算（Code mode，技術驗證 62）的測試：讀表、程式在 QuickJS 裡算、碰不到檔案和網路、找不到檔案、停止
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalFilesystem, Workspace } from '@mastra/core/workspace';
import { createFileTools, type TreeFilesystem } from './files.js';
import { codeModeInstructions, createCodeTools, readTable } from './table.js';
import { makePdf } from '@projecta/shared/node';

const tmp = () => fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'table-')));

/** 測試檔：officeparser 從 Markdown 產生（--- 分成兩個工作表） */
async function makeXlsx(md: string): Promise<string> {
  const d = tmp();
  const src = path.join(d, 'src.md');
  fs.writeFileSync(src, md);
  const { convert } = await import('officeparser');
  const f = path.join(d, '申請單.xlsx');
  fs.writeFileSync(f, Buffer.from((await convert(src, 'xlsx')).value as unknown as Uint8Array));
  return f;
}

// 跟使用者的表一樣：每一張單一列，後面附每月統計（每一列都重複帶當月的數字）
const MD =
  '| 單號 | 年月 | 結案否 | 年月 | 申請數 |\n| --- | --- | --- | --- | --- |\n' +
  '| A1 | 201601 | 1 | 201601 | 2 |\n| A2 | 201601 | 0 | 201601 | 2 |\n| A3 | 201602 | 1 | 201602 | 1 |\n' +
  '| A4 | 201701 |  | 201701 | 1 |\n\n---\n\n| 備註 |\n| --- |\n| 測試 |\n';

describe('讀表', () => {
  it('第一列當欄位名稱；重複的欄位名稱用「第 N 欄」；空的儲存格不列；各欄附幾列有值、幾種不同的值', async () => {
    const { sheets } = await readTable(await makeXlsx(MD));
    expect(sheets).toHaveLength(2);
    const s = sheets[0]!;
    expect(s.columns).toEqual([
      { name: '單號', filled: 4, distinct: 4 },
      { name: '年月', filled: 4, distinct: 3 },
      { name: '結案否', filled: 3, distinct: 2 },
      { name: '第 4 欄', filled: 4, distinct: 3 },
      { name: '申請數', filled: 4, distinct: 2 },
    ]);
    expect(s.rows[0]).toEqual({ 單號: 'A1', 年月: '201601', 結案否: '1', '第 4 欄': '201601', 申請數: '2' });
    expect(s.rows[3]).toEqual({ 單號: 'A4', 年月: '201701', '第 4 欄': '201701', 申請數: '1' });
    expect(sheets[1]!.rows).toEqual([{ 備註: '測試' }]);
  });

  it('只讀 xlsx；壞掉的檔案說原因', async () => {
    const d = tmp();
    const docx = path.join(d, 'a.docx');
    fs.writeFileSync(docx, 'x');
    await expect(readTable(docx)).rejects.toThrow('讀表只讀 Excel 試算表（xlsx）');
    const bad = path.join(d, 'b.xlsx');
    fs.writeFileSync(bad, 'not a zip');
    await expect(readTable(bad)).rejects.toThrow('檔案損壞、有密碼或格式不正確');
  });
});

describe('計算（execute_typescript）', () => {
  type Run = { success: boolean; result?: unknown; error?: { message: string; name?: string } };
  /** 一個資料夾掛成一棵樹（跟 App 的 Workspace 一樣是 mounts），加上同一棵樹的讀文件工具 */
  const tree = (mount: string, dir: string) => {
    const workspace = new Workspace({
      id: 'code-ws',
      mounts: { [mount]: new LocalFilesystem({ basePath: dir, instructions: '' }) },
    });
    const readDocument = createFileTools({
      fs: workspace.filesystem as unknown as TreeFilesystem,
      signal: new AbortController().signal,
      trash: async () => {},
      track: (_id, p) => p,
    }).readDocument;
    return { workspace, readDocument };
  };
  const run = async (
    code: string,
    more: { workspace?: object; readDocument?: unknown } = {},
    signal = new AbortController().signal,
  ) => {
    const tools = createCodeTools(more);
    const t = tools.execute_typescript as unknown as { execute: (i: unknown, c: unknown) => Promise<Run> };
    // 跟 Agent 一樣：工具的 context 帶著這次回答的 Workspace
    return t.execute(
      { code },
      {
        abortSignal: signal,
        workspace: more.workspace,
        observe: { span: (_n: string, f: () => unknown) => f(), log: () => {} },
      },
    );
  };

  it('說明是 Mastra 產生的：只有讀表、讀文件、讀文字檔；找檔案、Workspace 的讀檔、會改東西的不在裡面（技術驗證 68、73）', async () => {
    const s = codeModeInstructions();
    expect(s).toContain('declare function external_readTable(input: { path: string })');
    expect(s).toContain('filled');
    expect(s).toContain('declare function external_readText(input: { path: string })');
    expect(s).toContain('declare function external_readDocument(');
    expect(s.match(/declare function external_/g)).toHaveLength(3);
    // 最後是中立的例子：完整的樹裡路徑、程式裡只用 external_*（技術驗證 83）
    expect(s).toMatch(
      /例子（「附件的訂單\.xlsx，每個類別的金額合計」）[\s\S]*external_readTable\(\{ path: '\/附件\/1-0-訂單\.xlsx' \}\)[\s\S]*return sum;$/,
    );
    // 找檔案（列出、搜尋、檔案資訊）在外面做（技術驗證 73）；讀檔是給模型分段讀的（會截斷，技術驗證 68）
    for (const n of ['list_files', 'grep', 'file_stat', 'read_file'])
      expect(s).not.toContain(`external_mastra_workspace_${n}`);
    for (const n of ['write_file', 'edit_file', 'mkdir', 'delete', 'moveFiles', 'copyFiles', 'deleteFiles'])
      expect(s).not.toContain(n);
    // 內容固定：每次都一樣（前綴快取）
    expect(codeModeInstructions()).toBe(s);
  });

  it('多份檔案彙整：程式讀每一份 PDF（路徑是在外面找到的）、加總（技術驗證 64、73）', async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'code-ws-')));
    [1200, 345, 6000].forEach((a, i) => fs.writeFileSync(path.join(dir, `INV-${i + 1}.pdf`), makePdf([`TOTAL: ${a}`])));
    const r = await run(
      `const files = ['INV-1.pdf', 'INV-2.pdf', 'INV-3.pdf'];
       let total = 0;
       for (const f of files) {
         const d = await external_readDocument({ path: '/發票/' + f });
         total += Number(/TOTAL: (\\d+)/.exec(d.content)[1]);
       }
       let missing = '';
       try { await external_readDocument({ path: '/發票/沒有.pdf' }); } catch (e) { missing = String(e.message ?? e); }
       return { files: files.length, total, missing };`,
      tree('/發票', dir),
    );
    expect(r).toMatchObject({ success: true, result: { files: 3, total: 7545, missing: '找不到：/發票/沒有.pdf' } });
  });

  it('沒有授權資料夾也沒有附件：讀表、讀文件、讀文字檔還在（說明不變），呼叫時說沒有可讀的', async () => {
    const r = await run(
      `const out = [];
       for (const f of [
         () => external_readDocument({ path: '/a.pdf' }),
         () => external_readTable({ path: '/a.xlsx' }),
         () => external_readText({ path: '/a.txt' }),
       ])
         try { await f(); } catch (e) { out.push(String(e.message ?? e)); }
       return out;`,
    );
    const none = expect.stringContaining('沒有授權資料夾，也沒有附件');
    expect(r).toMatchObject({ success: true, result: [none, none, none] });
  });

  it('程式讀表（樹裡的路徑）、在程式裡算，只回傳結果', async () => {
    const file = await makeXlsx(MD);
    const r = await run(
      `const { sheets } = await external_readTable({ path: '/附件/申請單.xlsx' });
       const rows = sheets[0].rows.filter((x: Record<string, string>) => x['年月'].startsWith('2016'));
       return { total: rows.length, closed: rows.filter((x: Record<string, string>) => x['結案否'] === '1').length };`,
      tree('/附件', path.dirname(file)),
    );
    expect(r).toMatchObject({ success: true, result: { total: 3, closed: 2 } });
  });

  it('程式讀文字檔：拿到整份（超過 Workspace 讀檔一次回的量也是），沒有檔名、行號（技術驗證 68）；拿掉 BOM', async () => {
    const dir = tmp();
    // 3,000 列、約 96 KB：Workspace 的讀檔只回前面一段。開頭有 BOM（Excel 存的 CSV）：第一個欄位名稱不能多一個看不見的字
    const lines = Array.from({ length: 3000 }, (_, i) => `SO-${String(i + 1).padStart(5, '0')},零件,${i + 1}`);
    fs.writeFileSync(path.join(dir, '訂單.csv'), '﻿' + ['編號,類別,金額', ...lines].join('\n'));
    const r = await run(
      `const { text } = await external_readText({ path: '/訂單/訂單.csv' });
       const rows = text.split('\\n');
       let sum = 0;
       for (const l of rows.slice(1)) sum += Number(l.split(',')[2]);
       return { first: rows[0], rows: rows.length, sum };`,
      tree('/訂單', dir),
    );
    expect(r).toMatchObject({ success: true, result: { first: '編號,類別,金額', rows: 3001, sum: (3000 * 3001) / 2 } });
  });

  it('讀文字檔：找不到、資料夾、不是文字檔都是失敗，原因只有樹裡的路徑', async () => {
    const dir = tmp();
    fs.mkdirSync(path.join(dir, '子資料夾'));
    fs.writeFileSync(path.join(dir, '發票.pdf'), makePdf(['TOTAL: 1']));
    const r = (await run(
      `const out = [];
       for (const p of ['/文件/沒有.txt', '/文件/子資料夾', '/文件/發票.pdf'])
         try { await external_readText({ path: p }); } catch (e) { out.push(String(e.message ?? e)); }
       return out;`,
      tree('/文件', dir),
    )) as { success: boolean; result: string[] };
    expect(r.success).toBe(true);
    expect(r.result[0]).toContain('找不到：/文件/沒有.txt');
    expect(r.result[1]).toContain('這是資料夾，不是檔案：/文件/子資料夾');
    expect(r.result[2]).toContain('不是文字檔：/文件/發票.pdf（PDF、Office 檔用 readDocument，試算表用 readTable）');
    expect(r.result.join()).not.toContain(dir);
  });

  it('大的資料不會當掉：5 MB 的文字檔、多次讀了合併都算得完（預設會長大的記憶體兩種都當掉，技術驗證 71）', async () => {
    const dir = tmp();
    const line = 'SO-00001,零件,470\n';
    const count = Math.ceil(5_000_000 / line.length);
    fs.writeFileSync(path.join(dir, '大.csv'), line.repeat(count));
    fs.writeFileSync(path.join(dir, '小.csv'), line.repeat(50_000));
    const sum = `let sum = 0; for (const l of text.split('\\n')) if (l) sum += Number(l.split(',')[2]);`;
    const big = await run(
      `const { text } = await external_readText({ path: '/訂單/大.csv' }); ${sum} return sum;`,
      tree('/訂單', dir),
    );
    expect(big).toMatchObject({ success: true, result: count * 470 });
    // 每次約 900 KB，讀 10 次合併
    const merged = await run(
      `let text = ''; for (let i = 0; i < 10; i++) text += (await external_readText({ path: '/訂單/小.csv' })).text;
       ${sum} return sum;`,
      tree('/訂單', dir),
    );
    expect(merged).toMatchObject({ success: true, result: 500_000 * 470 });
    // QuickJS 是直譯器：單獨跑約 1 秒，整批測試一起跑時會超過預設的 5 秒
  }, 30_000);

  it('記憶體用完：程式失敗、原因是 out of memory，不當掉；下一次照常跑（技術驗證 71）', async () => {
    const r = (await run(
      `const a = []; for (let i = 0; i < 600; i++) { const b = new Uint8Array(1e6); b.fill(1); a.push(b); } return a.length;`,
    )) as { success: boolean; error?: { message?: string } };
    expect(r.success).toBe(false);
    expect(r.error?.message).toContain('out of memory');
    expect(await run('return 1 + 1')).toMatchObject({ success: true, result: 2 });
  });

  it('程式碰不到檔案、網路、系統指令', async () => {
    const r = await run('return [typeof require, typeof process, typeof fetch, typeof globalThis.Deno]');
    expect(r).toMatchObject({ success: true, result: ['undefined', 'undefined', 'undefined', 'undefined'] });
  });

  it('找不到檔案：程式拿到的錯誤只有樹裡的路徑，沒有電腦上的真實路徑', async () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'a.txt'), 'x');
    const r = (await run(
      `const out = [];
       for (const f of [() => external_readTable({ path: '/附件/沒有.xlsx' }), () => external_readDocument({ path: '/附件/沒有.pdf' })])
         try { await f(); } catch (e) { out.push(String(e.message ?? e)); }
       return out;`,
      tree('/附件', dir),
    )) as { success: boolean; result: string[] };
    expect(r.success).toBe(true);
    expect(r.result[0]).toContain('找不到：/附件/沒有.xlsx');
    expect(r.result[1]).toContain('找不到：/附件/沒有.pdf');
    expect(r.result.join()).not.toContain(dir);
  });

  it('已經按停止：Mastra 的計算不讓程式呼叫工具（停止的訊號從工具的 abortSignal 傳進去，讀表、讀文字檔自己不檢查）', async () => {
    const ac = new AbortController();
    ac.abort();
    const file = await makeXlsx(MD);
    const r = await run(
      `return await external_readTable({ path: '/附件/申請單.xlsx' })`,
      tree('/附件', path.dirname(file)),
      ac.signal,
    ).catch((e: unknown) => ({ success: false, thrown: String(e) }));
    expect(r.success).toBe(false);
  });
});
