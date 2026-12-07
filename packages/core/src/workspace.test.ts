// 本機檔案和大附件的 Workspace（07 §3.3、09 §24）：掛載名稱、哪些會掛上去
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildWorkspace, FULLTEXT_DIR, folderMounts, MCP_MOUNT } from './workspace.js';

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
  const noConfirm = async () => ({ decision: 'allow' as const });
  const mk = (folders: string[], attachmentDir: string) =>
    buildWorkspace({ folders, attachmentDir, signal: new AbortController().signal, confirm: noConfirm });

  it('沒有授權資料夾也沒有大附件：不掛（沒有檔案工具）', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    expect(mk([], path.join(root, 'att'))).toBeUndefined();
  });

  it('授權資料夾被刪掉了：不掛上去，也不會被建回來（技術驗證 26 第 5 部分）', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const docs = path.join(root, '文件');
    const gone = path.join(root, '已刪除');
    fs.mkdirSync(docs);
    const att = path.join(root, 'att');
    fs.mkdirSync(path.join(att, FULLTEXT_DIR), { recursive: true });
    fs.writeFileSync(path.join(att, FULLTEXT_DIR, '1-0-規章.txt'), 'x');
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
      signal: new AbortController().signal,
      confirm: noConfirm,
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
