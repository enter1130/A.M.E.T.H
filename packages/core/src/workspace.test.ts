// 本機檔案和附件的 Workspace（07 §3.3、09 §24）：掛載名稱、哪些會掛上去
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWorkspaceTools } from '@mastra/core/workspace';
import { createCodeTools, createFileTools, type TreeFilesystem } from '@projecta/tools';
import { makePdf } from '../../tools/src/test-pdf.js';
import { buildWorkspace, READABLE_DIR, folderMounts, MCP_MOUNT } from './workspace.js';

const W = process.platform === 'win32';

describe('掛載名稱（09 §24 決定 ⑦）', () => {
  it('資料夾的名稱；同名時前面加上一層的名稱；不會跟 /附件 撞名', () => {
    const p = (...s: string[]) => path.join(W ? 'C:\\' : '/', ...s);
    expect(folderMounts([p('Users', 'me', '下載'), p('Users', 'me', '文件')])).toEqual({
      '/下載': p('Users', 'me', '下載'),
      '/文件': p('Users', 'me', '文件'),
    });
    expect(Object.keys(folderMounts([p('Users', 'me', '下載'), p('工作', '下載')]))).toEqual([
      '/me-下載',
      '/工作-下載',
    ]);
    expect(Object.keys(folderMounts([p('資料', '附件')]))).toEqual(['/資料-附件']);
    expect(Object.keys(folderMounts([p('資料', 'MCP輸出')]))).toEqual(['/資料-MCP輸出']);
  });
});

describe('buildWorkspace', () => {
  const mk = (folders: string[], attachmentDir: string) => buildWorkspace({ folders, attachmentDir });

  it('沒有授權資料夾也沒有附件：不掛（沒有檔案工具）', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    expect(mk([], path.join(root, 'att'))).toBeUndefined();
  });

  it('授權資料夾被刪掉了：不掛上去，也不會被建回來（技術驗證 26 第 5 部分）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const docs = path.join(root, '文件');
    const gone = path.join(root, '已刪除');
    fs.mkdirSync(docs);
    const att = path.join(root, 'att');
    fs.mkdirSync(path.join(att, READABLE_DIR), { recursive: true });
    fs.writeFileSync(path.join(att, READABLE_DIR, '1-0-規章.txt'), 'x');
    const ws = mk([docs, gone], att)!;
    await ws.init();
    expect(fs.existsSync(gone)).toBe(false);
    expect(await ws.filesystem!.readdir('/')).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: '附件' }), expect.objectContaining({ name: '文件' })]),
    );
    expect((await ws.filesystem!.readdir('/')).map((e) => e.name)).not.toContain('已刪除');
  });

  it('MCP 的工作資料夾：裡面有東西才掛成 /MCP輸出，可寫（搬得走，技術驗證 27）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const mcpDir = path.join(root, 'tmp', 'mcp');
    const args = {
      folders: [],
      attachmentDir: path.join(root, 'att'),
    };
    expect(buildWorkspace({ ...args, mcpDir })).toBeUndefined();
    fs.mkdirSync(path.join(mcpDir, 'playwright'), { recursive: true });
    fs.writeFileSync(path.join(mcpDir, 'playwright', 'a.png'), 'x');
    const ws = buildWorkspace({ ...args, mcpDir })!;
    expect((ws.filesystem as unknown as { mountPaths: string[] }).mountPaths).toEqual([MCP_MOUNT]);
    expect(ws.filesystem!.readOnly).toBeFalsy();
    expect(await ws.filesystem!.exists(`${MCP_MOUNT}/playwright/a.png`)).toBe(true);
  });
});

describe('/附件 裡有原始檔和讀出來的文字（跟授權資料夾一樣，2026-12-10）', () => {
  type Tool = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };

  it('真的 Workspace：列出、搜尋、讀檔照 Mastra 原生的（二進位檔不當文字）；讀文件、讀表用樹裡的路徑讀原始檔', async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'att-')));
    const full = path.join(dir, READABLE_DIR);
    fs.mkdirSync(full);
    const md = path.join(dir, 'src.md');
    fs.writeFileSync(md, '| 品名 | 小計 |\n| --- | --- |\n| 真空幫浦 | 170000 |\n');
    const { convert } = await import('officeparser');
    fs.writeFileSync(
      path.join(full, '1-0-表.xlsx'),
      Buffer.from((await convert(md, 'xlsx')).value as unknown as Uint8Array),
    );
    fs.writeFileSync(path.join(full, '1-0-表.xlsx.txt'), '| 品名 | 小計 |\n| 真空幫浦 | 170000 |');
    fs.writeFileSync(path.join(full, '1-1-報價.pdf'), makePdf(['TOTAL 128400']));
    fs.writeFileSync(path.join(full, '1-1-報價.pdf.txt'), '--- 第 1 頁 ---\nTOTAL 128400');
    const signal = new AbortController().signal;
    const ws = buildWorkspace({ folders: [], attachmentDir: dir })!;
    const wsTools = (await createWorkspaceTools(ws as never)) as unknown as Record<string, Tool>;
    const use = async (name: string, input: unknown) => String(await wsTools[name]!.execute(input, { workspace: ws }));

    const list = await use('mastra_workspace_list_files', { path: '/附件' });
    for (const n of ['1-0-表.xlsx', '1-0-表.xlsx.txt', '1-1-報價.pdf', '1-1-報價.pdf.txt']) expect(list).toContain(n);
    // 搜尋：只搜文字檔，原始檔（xlsx、pdf）跳過
    const grep = await use('mastra_workspace_grep', { pattern: '真空幫浦|TOTAL', path: '/附件' });
    expect(grep).toContain('1-0-表.xlsx.txt');
    expect(grep).toContain('1-1-報價.pdf.txt');
    expect(grep).not.toMatch(/表\.xlsx:|報價\.pdf:/);
    // 讀檔讀到原始檔：不會把二進位內容當文字塞給模型
    for (const n of ['1-0-表.xlsx', '1-1-報價.pdf']) {
      const r = await use('mastra_workspace_read_file', { path: `/附件/${n}` }).catch((e: unknown) => String(e));
      expect(r.length).toBeLessThan(600);
      expect(r).not.toContain('PK\u0003\u0004');
      expect(r).not.toContain('%PDF');
    }
    expect(await use('mastra_workspace_read_file', { path: '/附件/1-0-表.xlsx.txt' })).toContain('真空幫浦');

    const fileTools = createFileTools({
      fs: ws.filesystem as unknown as TreeFilesystem,
      signal,
      trash: async () => {},
      track: (_id, p) => p,
    });
    const readDocument = fileTools.readDocument as unknown as Tool;
    expect(await readDocument.execute({ path: '/附件/1-0-表.xlsx' }, {})).toMatchObject({
      content: expect.stringContaining('| 真空幫浦 | 170000 |'),
    });
    expect(await readDocument.execute({ path: '/附件/1-1-報價.pdf' }, {})).toMatchObject({
      content: '--- 第 1 頁 ---\nTOTAL 128400',
    });
    const code = (await createCodeTools({ signal, workspace: ws, readDocument })).execute_typescript as unknown as Tool;
    const out = await code.execute(
      { code: `const { sheets } = await external_readTable({ path: '/附件/1-0-表.xlsx' }); return sheets[0].rows[0];` },
      { abortSignal: signal, workspace: ws, observe: { span: (_n: string, f: () => unknown) => f(), log: () => {} } },
    );
    expect(out).toMatchObject({ success: true, result: { 品名: '真空幫浦', 小計: '170000' } });
  });
});
