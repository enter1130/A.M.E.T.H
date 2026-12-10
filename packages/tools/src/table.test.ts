// 計算（Code mode，技術驗證 62）的測試：讀表、程式在 QuickJS 裡算、碰不到檔案和網路、找不到檔案、停止
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { LocalFilesystem, Workspace } from '@mastra/core/workspace';
import { createFileTools, type TreeFilesystem } from './files.js';
import { codeModeInstructions, createCodeTools, readTable } from './table.js';
import { makePdf } from './test-pdf.js';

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
  type Run = { success: boolean; result?: unknown; error?: { message: string } };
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
    const tools = await createCodeTools({ signal, ...more });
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

  it('說明是 Mastra 產生的：讀表、讀文件、Workspace 的唯讀工具；會改東西的不在裡面（技術驗證 64）', async () => {
    const s = await codeModeInstructions();
    expect(s).toContain('declare function external_readTable(input: { path: string })');
    expect(s).toContain('filled');
    for (const n of [
      'readDocument',
      'mastra_workspace_read_file',
      'mastra_workspace_list_files',
      'mastra_workspace_file_stat',
      'mastra_workspace_grep',
    ])
      expect(s).toContain(`declare function external_${n}(`);
    for (const n of ['write_file', 'edit_file', 'mkdir', 'delete', 'moveFiles', 'copyFiles', 'deleteFiles'])
      expect(s).not.toContain(n);
    // 內容固定：每次都一樣（前綴快取）
    expect(await codeModeInstructions()).toBe(s);
  });

  it('多份檔案彙整：程式列出資料夾、讀每一份 PDF、加總（技術驗證 64）', async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'code-ws-')));
    [1200, 345, 6000].forEach((a, i) => fs.writeFileSync(path.join(dir, `INV-${i + 1}.pdf`), makePdf([`TOTAL: ${a}`])));
    fs.writeFileSync(path.join(dir, '說明.txt'), '發票');
    const r = await run(
      `const list: string = await external_mastra_workspace_list_files({ path: '/發票' });
       const files = list.split('\\n').map((l) => l.trim()).filter((l) => l.endsWith('.pdf'));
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

  it('沒有授權資料夾也沒有附件：讀表、讀文件、Workspace 的工具還在（說明不變），呼叫時說沒有可讀的', async () => {
    const r = await run(
      `const out = [];
       for (const f of [
         () => external_mastra_workspace_list_files({ path: '/' }),
         () => external_readDocument({ path: '/a.pdf' }),
         () => external_readTable({ path: '/a.xlsx' }),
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

  it('已經按停止：不讀檔', async () => {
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
