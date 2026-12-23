// 本機檔案和附件的 Workspace（07 §3.3、09 §24）：掛載名稱、哪些會掛上去
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createWorkspaceTools } from '@mastra/core/workspace';
import { createCodeTools, createFileTools, type TreeFilesystem } from '@projecta/tools';
import {
  buildWorkspace,
  READABLE_DIR,
  folderMounts,
  MCP_MOUNT,
  OWN_MOUNT,
  savedFilesOf,
  workspaceToolAsk,
} from './workspace.js';
import { makePdf, makeOffice } from '@projecta/shared/testing';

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

type Tool = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
/** 測試用的助理的資料夾：放在測試資料夾的 own（還不存在） */
const ownOf = (root: string) => path.join(root, 'own');
const mountsOf = (ws: ReturnType<typeof buildWorkspace>) =>
  (ws.filesystem as unknown as { mountPaths: string[] }).mountPaths;

describe('buildWorkspace', () => {
  const mk = (folders: string[], attachmentDir: string) =>
    buildWorkspace({ folders, ownFolder: ownOf(path.dirname(attachmentDir)), attachmentDir });

  it('助理的資料夾一直掛著（UI-34）：第一次用到才建；路徑只有檔名的存進去，檔案標籤的實際位置也在裡面（技術驗證 105）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const ws = mk([], path.join(root, 'att'));
    expect(mountsOf(ws)).toEqual([OWN_MOUNT]);
    expect(fs.existsSync(ownOf(root))).toBe(false);
    const tools = (await createWorkspaceTools(ws as never)) as unknown as Record<string, Tool>;
    const ctx = { workspace: ws };
    await tools.mastra_workspace_write_file!.execute({ path: 'a.txt', content: 'x' }, ctx);
    expect(fs.readFileSync(path.join(ownOf(root), 'a.txt'), 'utf8')).toBe('x');
    // 回答裡的檔案標籤：用同一棵樹算實際位置（Mastra 的回傳只有絕對路徑才附）
    const saved = savedFilesOf(ws.filesystem);
    const own = (f: string) => path.join(ownOf(root), f);
    expect(saved('mastra_workspace_write_file', { path: 'a.txt' }, 'ok')).toEqual([own('a.txt')]);
    expect(saved('mastra_workspace_write_file', { path: `${OWN_MOUNT}/a.txt` }, 'ok')).toEqual([own('a.txt')]);
    // 修改、複製、搬移也有（全面檢查）：複製、搬移照結果裡做成的目的地，沒做成的不算
    expect(saved('mastra_workspace_edit_file', { path: 'a.txt' }, 'ok')).toEqual([own('a.txt')]);
    const moved = { done: [{ from: 'a.txt', to: `${OWN_MOUNT}/報告/a.txt` }], errors: ['找不到：b.txt'] };
    expect(saved('moveFiles', { items: [] }, moved)).toEqual([own(path.join('報告', 'a.txt'))]);
    expect(saved('copyFiles', { items: [] }, moved)).toEqual([own(path.join('報告', 'a.txt'))]);
    expect(saved('deleteFiles', { paths: ['a.txt'] }, { done: ['a.txt'] })).toEqual([]);
    expect(saved('mastra_workspace_read_file', { path: 'a.txt' }, 'x')).toEqual([]);
    await tools.mastra_workspace_mkdir!.execute({ path: '報告' }, ctx);
    expect(fs.statSync(path.join(ownOf(root), '報告')).isDirectory()).toBe(true);
    expect(String(await tools.mastra_workspace_read_file!.execute({ path: `${OWN_MOUNT}/a.txt` }, ctx))).toContain('x');
  });

  it('read_file 的圖片：只有附件收的那幾種當圖片；太大的先縮小（全面檢查 08E-27，技術驗證 109）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const dir = path.join(root, '圖');
    fs.mkdirSync(dir);
    const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
    fs.writeFileSync(path.join(dir, 'small.png'), Buffer.from(PNG_1PX, 'base64'));
    fs.writeFileSync(path.join(dir, 'logo.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    fs.writeFileSync(path.join(dir, 'big.png'), Buffer.alloc(6 * 1024 * 1024, 1));
    const shrunk: string[] = [];
    const ws = buildWorkspace({
      folders: [dir],
      ownFolder: ownOf(root),
      attachmentDir: path.join(root, 'att'),
      shrink: async (data) => (shrunk.push(data), { data: 'c21hbGw=', mediaType: 'image/jpeg' }),
    });
    const tools = (await createWorkspaceTools(ws as never)) as unknown as Record<string, Tool>;
    const read = (p: string) => tools.mastra_workspace_read_file!.execute({ path: `/圖/${p}` }, { workspace: ws });
    // 一般的 png：照 read_file 原本的，當圖片
    expect(await read('small.png')).toMatchObject({ __workspaceMedia: true, mediaType: 'image/png', data: PNG_1PX });
    // svg：不當圖片（伺服器解不開會整個請求被拒），read_file 只回檔案資訊
    expect(await read('logo.svg')).not.toHaveProperty('__workspaceMedia');
    // 太大的 png：交給縮圖，送縮過的
    expect(await read('big.png')).toMatchObject({ __workspaceMedia: true, mediaType: 'image/jpeg', data: 'c21hbGw=' });
    expect(shrunk).toHaveLength(1);
  });

  it('授權資料夾被刪掉了：不掛上去，也不會被建回來（技術驗證 26 第 5 部分）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const docs = path.join(root, '文件');
    const gone = path.join(root, '已刪除');
    fs.mkdirSync(docs);
    const att = path.join(root, 'att');
    fs.mkdirSync(path.join(att, READABLE_DIR), { recursive: true });
    fs.writeFileSync(path.join(att, READABLE_DIR, '1-0-規章.txt'), 'x');
    const ws = mk([docs, gone], att);
    await ws.init();
    expect(fs.existsSync(gone)).toBe(false);
    expect(await ws.filesystem.readdir('/')).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: '附件' }), expect.objectContaining({ name: '文件' })]),
    );
    expect((await ws.filesystem.readdir('/')).map((e) => e.name)).not.toContain('已刪除');
  });

  it('MCP 的工作資料夾：裡面有東西才掛成 /MCP輸出（技術驗證 27）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const mcpDir = path.join(root, 'tmp', 'mcp');
    const args = {
      folders: [],
      ownFolder: ownOf(root),
      attachmentDir: path.join(root, 'att'),
    };
    expect(mountsOf(buildWorkspace({ ...args, mcpDir }))).toEqual([OWN_MOUNT]);
    fs.mkdirSync(path.join(mcpDir, 'playwright'), { recursive: true });
    fs.writeFileSync(path.join(mcpDir, 'playwright', 'a.png'), 'x');
    const ws = buildWorkspace({ ...args, mcpDir });
    expect(mountsOf(ws)).toEqual([MCP_MOUNT, OWN_MOUNT]);
    expect(await ws.filesystem.exists(`${MCP_MOUNT}/playwright/a.png`)).toBe(true);
  });

  it('/MCP輸出 不能存檔、改檔、建資料夾、複製或搬進來，錯誤說可以存檔的資料夾在哪；搬出去、複製出去照舊（技術驗證 86）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const mcpDir = path.join(root, 'tmp', 'mcp');
    const docs = path.join(root, '文件');
    fs.mkdirSync(docs);
    fs.writeFileSync(path.join(docs, '表.csv'), 'a,b\n');
    for (const f of ['a.png', 'b.png', '整批/1.png', '整批/子/2.png']) {
      fs.mkdirSync(path.dirname(path.join(mcpDir, 'playwright', f)), { recursive: true });
      fs.writeFileSync(path.join(mcpDir, 'playwright', f), f);
    }
    const ws = buildWorkspace({
      folders: [docs],
      ownFolder: ownOf(root),
      attachmentDir: path.join(root, 'att'),
      mcpDir,
    });
    await ws.init();
    const tools = (await createWorkspaceTools(ws as never)) as unknown as Record<string, Tool>;
    const ctx = { workspace: ws };
    const refused =
      /^\/MCP輸出 是 App 的暫存資料夾，不能在這裡存檔或建資料夾（只能把裡面的檔案搬出去、複製出去）。可以存檔的資料夾：\/助理的資料夾、\/文件$/;
    const err = (p: Promise<unknown>) =>
      p.then(
        () => 'ok',
        (e: Error) => e.message,
      );
    await expect(
      err(tools.mastra_workspace_write_file!.execute({ path: '/MCP輸出/文件/餐廳.csv', content: 'x' }, ctx)),
    ).resolves.toMatch(refused);
    await expect(err(tools.mastra_workspace_mkdir!.execute({ path: '/MCP輸出/文件' }, ctx))).resolves.toMatch(refused);
    await tools.mastra_workspace_read_file!.execute({ path: '/MCP輸出/playwright/a.png' }, ctx);
    await expect(
      err(
        tools.mastra_workspace_edit_file!.execute(
          { path: '/MCP輸出/playwright/a.png', old_string: 'a.png', new_string: 'x' },
          ctx,
        ),
      ),
    ).resolves.toMatch(refused);
    // 複製進來、在裡面複製或改名都不行
    const fsys = ws.filesystem;
    await expect(err(fsys.copyFile('/文件/表.csv', '/MCP輸出/表.csv'))).resolves.toMatch(refused);
    await expect(err(fsys.copyFile('/MCP輸出/playwright/a.png', '/MCP輸出/c.png'))).resolves.toMatch(refused);
    await expect(err(fsys.moveFile('/MCP輸出/playwright/a.png', '/MCP輸出/c.png'))).resolves.toMatch(refused);
    expect(fs.readdirSync(mcpDir)).toEqual(['playwright']);
    expect(fs.readFileSync(path.join(mcpDir, 'playwright', 'a.png'), 'utf8')).toBe('a.png');

    // 搬出去、複製出去（檔案和整個資料夾）：用 App 的搬移、複製
    const files = createFileTools({
      fs: fsys as unknown as TreeFilesystem,
      signal: new AbortController().signal,
      trash: async () => {},
      track: (_id, p) => p,
    });
    const use = (name: 'moveFiles' | 'copyFiles', items: { from: string; to: string }[]) =>
      (files[name] as unknown as Tool).execute({ items }, {});
    expect(await use('moveFiles', [{ from: '/MCP輸出/playwright/a.png', to: '/文件/a.png' }])).toMatchObject({
      errors: [],
    });
    expect(await use('copyFiles', [{ from: '/MCP輸出/playwright/b.png', to: '/文件/b.png' }])).toMatchObject({
      errors: [],
    });
    expect(await use('moveFiles', [{ from: '/MCP輸出/playwright/整批', to: '/文件/整批' }])).toMatchObject({
      errors: [],
    });
    expect(fs.readFileSync(path.join(docs, 'a.png'), 'utf8')).toBe('a.png');
    expect(fs.readFileSync(path.join(docs, 'b.png'), 'utf8')).toBe('b.png');
    expect(fs.readFileSync(path.join(docs, '整批', '子', '2.png'), 'utf8')).toBe('整批/子/2.png');
    expect(fs.readdirSync(path.join(mcpDir, 'playwright')).sort()).toEqual(['b.png']);
  });

  it('寫了資料夾但對不到：錯誤說可以存檔的資料夾在哪，不會建在助理的資料夾裡；列出「.」照原生的（技術驗證 88、105）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const docs = path.join(root, 'private');
    fs.mkdirSync(docs);
    fs.writeFileSync(path.join(docs, 'a.txt'), 'a');
    const ws = buildWorkspace({ folders: [docs], ownFolder: ownOf(root), attachmentDir: path.join(root, 'att') });
    await ws.init();
    const tools = (await createWorkspaceTools(ws as never)) as unknown as Record<string, Tool>;
    const ctx = { workspace: ws };
    const err = (p: Promise<unknown>) =>
      p.then(
        () => 'ok',
        (e: Error) => e.message,
      );
    const note = (p: string) => `「${p}」不在任何資料夾裡。可以存檔的資料夾：/助理的資料夾、/private`;
    await expect(
      err(tools.mastra_workspace_write_file!.execute({ path: '/文件/餐廳.csv', content: 'x' }, ctx)),
    ).resolves.toBe(note('/文件/餐廳.csv'));
    await expect(err(tools.mastra_workspace_mkdir!.execute({ path: '文件/報告' }, ctx))).resolves.toBe(
      note('文件/報告'),
    );
    await expect(err(ws.filesystem.copyFile('/private/a.txt', '/文件/a.txt'))).resolves.toBe(note('/文件/a.txt'));
    // 只寫了掛上去的資料夾名稱（沒有 /）：是那個資料夾，不是助理的資料夾裡的新東西
    expect(ws.filesystem.treePath('private')).toBe('/private');
    expect(ws.filesystem.resolveAbsolutePath('private')).toBe(docs);
    // / 開頭的是資料夾名稱，不是只有檔名：照樣說可以存檔的資料夾在哪
    await expect(err(tools.mastra_workspace_mkdir!.execute({ path: '/文件' }, ctx))).resolves.toBe(note('/文件'));
    await expect(err(tools.mastra_workspace_list_files!.execute({ path: '/文件' }, ctx))).resolves.toBe(note('/文件'));
    const listed = String(await tools.mastra_workspace_list_files!.execute({ path: '.' }, ctx));
    expect(listed).toContain('private');
    expect(listed).toContain('助理的資料夾');
    expect(fs.readdirSync(root).sort()).toEqual(['own', 'private']);
    expect(fs.readdirSync(ownOf(root))).toEqual([]);
    // Mastra 的英文錯誤換成中文、路徑用樹裡的（全面檢查 08E-12）
    await expect(err(ws.filesystem.readFile('/private/沒有.txt'))).resolves.toBe('找不到：/private/沒有.txt');
    fs.writeFileSync(path.join(docs, 'b.txt'), 'b');
    await expect(err(ws.filesystem.moveFile('/private/a.txt', '/private/b.txt', { overwrite: false }))).resolves.toBe(
      '已經有同名的了：/private/b.txt',
    );
  });

  it('回答中移除授權：那個資料夾不能再讀寫、不問，錯誤說原因、不列它；別的照常（全面檢查 13、08E-38）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const docs = path.join(root, 'private');
    const work = path.join(root, 'work');
    fs.mkdirSync(docs);
    fs.mkdirSync(work);
    fs.writeFileSync(path.join(docs, 'a.txt'), 'a');
    fs.writeFileSync(path.join(work, 'b.txt'), 'b');
    let granted = [docs, work];
    const ws = buildWorkspace({
      folders: [docs, work],
      ownFolder: ownOf(root),
      attachmentDir: path.join(root, 'att'),
      stillAllowed: (dir) => granted.includes(dir),
    });
    await ws.init();
    const err = (p: Promise<unknown>) =>
      p.then(
        () => 'ok',
        (e: Error) => e.message,
      );
    expect(String(await ws.filesystem.readFile('/private/a.txt'))).toBe('a');
    granted = [work];
    const gone = '「/private」已經移除授權，不能再讀寫。可以存檔的資料夾：/助理的資料夾、/work';
    await expect(err(ws.filesystem.readFile('/private/a.txt'))).resolves.toBe(gone);
    await expect(err(ws.filesystem.writeFile('/private/c.txt', 'c'))).resolves.toBe(gone);
    await expect(err(ws.filesystem.copyFile('/work/b.txt', '/private/b.txt'))).resolves.toBe(gone);
    await expect(err(ws.filesystem.exists('/private/a.txt'))).resolves.toBe(gone);
    expect(() => ws.filesystem.resolveAbsolutePath('/private/a.txt')).toThrow(gone);
    expect(ws.filesystem.canSave('/private/c.txt')).toBe(false);
    expect(
      await workspaceToolAsk(ws.filesystem)('mastra_workspace_write_file', { path: '/private/c.txt', content: 'c' }),
    ).toBeUndefined();
    expect(fs.existsSync(path.join(docs, 'c.txt'))).toBe(false);
    // 對不到的錯誤也不列移除的
    await expect(err(ws.filesystem.readFile('/文件/a.txt'))).resolves.toBe(
      '「/文件/a.txt」不在任何資料夾裡。可以存檔的資料夾：/助理的資料夾、/work',
    );
    expect(String(await ws.filesystem.readFile('/work/b.txt'))).toBe('b');
    // 又加回來：照常
    granted = [docs, work];
    expect(String(await ws.filesystem.readFile('/private/a.txt'))).toBe('a');
  });

  it('存檔、改檔、建資料夾：存得了才問；對不到的、/附件、/MCP輸出 不問（一定失敗，技術驗證 93）；卡上放要做什麼（UI-33）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const docs = path.join(root, 'private');
    fs.mkdirSync(docs);
    fs.writeFileSync(path.join(docs, '報價單.csv'), '舊的');
    const att = path.join(root, 'att');
    fs.mkdirSync(path.join(att, READABLE_DIR), { recursive: true });
    fs.writeFileSync(path.join(att, READABLE_DIR, '1-0-a.txt'), 'x');
    const mcpDir = path.join(root, 'mcp');
    fs.mkdirSync(mcpDir);
    fs.writeFileSync(path.join(mcpDir, 'a.png'), 'x');
    const ws = buildWorkspace({ folders: [docs], ownFolder: ownOf(root), attachmentDir: att, mcpDir });
    const ask = workspaceToolAsk(ws.filesystem);
    expect(await ask('mastra_workspace_write_file', { path: '/private/餐廳.csv', content: 'a,b' })).toEqual({
      level: 'confirm',
      reason: '寫入「餐廳.csv」',
      show: { kind: 'text', text: 'a,b' },
    });
    // 已經有這個檔案：說會蓋掉（Mastra 的 write_file 預設覆寫）；明說不覆寫的不說（會失敗，不會蓋掉）
    expect(await ask('mastra_workspace_write_file', { path: '/private/報價單.csv', content: '新的' })).toMatchObject({
      show: { kind: 'text', text: '新的', overwrite: true },
    });
    expect(
      await ask('mastra_workspace_write_file', { path: '/private/報價單.csv', content: '新的', overwrite: false }),
    ).toMatchObject({ show: { kind: 'text', text: '新的' } });
    expect(
      await ask('mastra_workspace_edit_file', { path: '/private/報價單.csv', old_string: '舊的', new_string: '新的' }),
    ).toEqual({
      level: 'confirm',
      reason: '修改「報價單.csv」',
      show: { kind: 'edit', before: '舊的', after: '新的' },
    });
    expect(await ask('mastra_workspace_mkdir', { path: '/private/報告' })).toEqual({
      level: 'confirm',
      reason: '建立資料夾「報告」',
      show: { kind: 'items', items: [{ name: '報告', sub: 'private' }] },
    });
    // 只有檔名：存進助理的資料夾，問；卡上的位置是樹裡的完整路徑
    expect(await ask('mastra_workspace_write_file', { path: 'restaurants.csv', content: 'x' })).toMatchObject({
      reason: '寫入「restaurants.csv」',
    });
    expect(await ask('mastra_workspace_mkdir', { path: '報告' })).toMatchObject({
      show: { kind: 'items', items: [{ name: '報告', sub: '助理的資料夾' }] },
    });
    expect(await ask('mastra_workspace_edit_file', { path: '/文件/待辦.txt' })).toBeUndefined();
    expect(await ask('mastra_workspace_write_file', { path: `${MCP_MOUNT}/a.txt` })).toBeUndefined();
    expect(await ask('mastra_workspace_write_file', { path: '/附件/a.txt' })).toBeUndefined();
    expect(await ask('mastra_workspace_mkdir', { path: `${MCP_MOUNT}/x` })).toBeUndefined();
    expect(await ask('mastra_workspace_read_file', { path: '/private/a.txt' })).toBeUndefined();
  });

  it('/MCP輸出 的錯誤：沒有授權資料夾時只說助理的資料夾', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const mcpDir = path.join(root, 'tmp', 'mcp');
    fs.mkdirSync(mcpDir, { recursive: true });
    fs.writeFileSync(path.join(mcpDir, 'a.png'), 'x');
    const ws = buildWorkspace({ folders: [], ownFolder: ownOf(root), attachmentDir: path.join(root, 'att'), mcpDir });
    await expect(ws.filesystem.mkdir('/MCP輸出/x')).rejects.toThrow(/。可以存檔的資料夾：\/助理的資料夾$/);
  });
});

describe('CSV 開頭補 BOM（2026-12-15）', () => {
  it('write_file 寫 CSV 補 BOM；改檔、再寫一次不重複補；別的檔案不補；複製照原樣', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const docs = path.join(root, '文件');
    const work = path.join(root, '工作');
    fs.mkdirSync(docs);
    fs.mkdirSync(work);
    const ws = buildWorkspace({ folders: [docs, work], ownFolder: ownOf(root), attachmentDir: path.join(root, 'att') });
    await ws.init();
    const tools = (await createWorkspaceTools(ws as never)) as unknown as Record<string, Tool>;
    const ctx = { workspace: ws };
    const bytes = (f: string) => fs.readFileSync(f);
    const BOM = Buffer.from([0xef, 0xbb, 0xbf]);
    await tools.mastra_workspace_write_file!.execute({ path: '/文件/表.csv', content: '名稱,數量\n蘋果,3\n' }, ctx);
    const csv = path.join(docs, '表.csv');
    expect(bytes(csv).subarray(0, 3)).toEqual(BOM);
    expect(bytes(csv).toString('utf8')).toBe('\uFEFF名稱,數量\n蘋果,3\n');
    await tools.mastra_workspace_edit_file!.execute(
      { path: '/文件/表.csv', old_string: '蘋果,3', new_string: '香蕉,5' },
      ctx,
    );
    expect(bytes(csv).toString('utf8')).toBe('\uFEFF名稱,數量\n香蕉,5\n');
    await tools.mastra_workspace_write_file!.execute({ path: '/文件/表.csv', content: '\uFEFFa,b\n' }, ctx);
    expect(bytes(csv).toString('utf8')).toBe('\uFEFFa,b\n');
    await tools.mastra_workspace_write_file!.execute({ path: '/文件/說明.txt', content: '文字' }, ctx);
    expect(bytes(path.join(docs, '說明.txt')).toString('utf8')).toBe('文字');
    // 跨資料夾複製：照原樣（沒有 BOM 的不會被補）
    fs.writeFileSync(path.join(docs, '舊.csv'), 'x,y\n');
    await ws.filesystem.copyFile('/文件/舊.csv', '/工作/舊.csv');
    expect(bytes(path.join(work, '舊.csv')).toString('utf8')).toBe('x,y\n');
  });
});

describe('/附件 裡有原始檔和讀出來的文字（跟授權資料夾一樣，2026-12-10）', () => {
  it('真的 Workspace：列出、搜尋、讀檔照 Mastra 原生的（二進位檔不當文字）；讀文件、讀表用樹裡的路徑讀原始檔', async () => {
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'att-')));
    const full = path.join(dir, READABLE_DIR);
    fs.mkdirSync(full);
    fs.writeFileSync(
      path.join(full, '1-0-表.xlsx'),
      await makeOffice('| 品名 | 小計 |\n| --- | --- |\n| 真空幫浦 | 170000 |\n', 'xlsx'),
    );
    // 試算表只有原始檔（技術驗證 73）；PDF 有原始檔＋讀出來的文字
    fs.writeFileSync(path.join(full, '1-1-報價.pdf'), makePdf(['TOTAL 128400']));
    fs.writeFileSync(path.join(full, '1-1-報價.pdf.txt'), '--- 第 1 頁 ---\nTOTAL 128400');
    const signal = new AbortController().signal;
    const ws = buildWorkspace({ folders: [], ownFolder: ownOf(dir), attachmentDir: dir });
    const wsTools = (await createWorkspaceTools(ws as never)) as unknown as Record<string, Tool>;
    const use = async (name: string, input: unknown) => String(await wsTools[name]!.execute(input, { workspace: ws }));

    const list = await use('mastra_workspace_list_files', { path: '/附件' });
    for (const n of ['1-0-表.xlsx', '1-1-報價.pdf', '1-1-報價.pdf.txt']) expect(list).toContain(n);
    expect(list).not.toContain('1-0-表.xlsx.txt');
    // 搜尋：只搜文字檔，原始檔（xlsx、pdf）跳過
    const grep = await use('mastra_workspace_grep', { pattern: '真空幫浦|TOTAL', path: '/附件' });
    expect(grep).toContain('1-1-報價.pdf.txt');
    expect(grep).not.toMatch(/表\.xlsx:|報價\.pdf:/);
    // 讀檔讀到原始檔：不會把二進位內容當文字塞給模型
    for (const n of ['1-0-表.xlsx', '1-1-報價.pdf']) {
      const r = await use('mastra_workspace_read_file', { path: `/附件/${n}` }).catch((e: unknown) => String(e));
      expect(r.length).toBeLessThan(600);
      expect(r).not.toContain('PK\u0003\u0004');
      expect(r).not.toContain('%PDF');
    }
    expect(await use('mastra_workspace_read_file', { path: '/附件/1-1-報價.pdf.txt' })).toContain('TOTAL 128400');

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
    const code = (await createCodeTools({ workspace: ws, readDocument })).execute_typescript as unknown as Tool;
    const out = await code.execute(
      { code: `const { sheets } = await external_readTable({ path: '/附件/1-0-表.xlsx' }); return sheets[0].rows[0];` },
      { abortSignal: signal, workspace: ws, observe: { span: (_n: string, f: () => unknown) => f(), log: () => {} } },
    );
    expect(out).toMatchObject({ success: true, result: { 品名: '真空幫浦', 小計: '170000' } });
  });
});
