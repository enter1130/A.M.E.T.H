// 路徑檢查的測試（07 §3.3）：用暫時資料夾，不碰使用者的檔案
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  assistantFilesRoot,
  checkAccess,
  checkFolderToAdd,
  checkTrash,
  isInside,
  normalizeInput,
  realPathDeep,
} from './paths.js';

let root: string;
let docs: string;
let docs2: string;
let appData: string;
let outside: string;
beforeAll(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'paths-')));
  docs = path.join(root, 'Docs');
  docs2 = path.join(root, 'Docs2');
  appData = path.join(docs, 'projectA');
  outside = path.join(root, 'Outside');
  for (const d of [docs, docs2, appData, outside, path.join(docs, '發票')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(docs, '報價單.txt'), 'x');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'x');
  // 白名單裡放一個連到白名單外面的連結（Windows 用 junction，不用系統管理員權限）
  fs.symlinkSync(outside, path.join(docs, 'link-out'), 'junction');
});

describe('isInside', () => {
  it('「Docs2」不算在「Docs」裡；本身算在裡面', () => {
    expect(isInside(path.join(docs2, 'a.txt'), docs)).toBe(false);
    expect(isInside(docs, docs)).toBe(true);
    expect(isInside(path.join(docs, 'a', 'b'), docs)).toBe(true);
  });
  it.runIf(process.platform === 'win32')('Windows 不分大小寫', () => {
    expect(isInside(path.join(docs.toUpperCase(), 'a.txt'), docs)).toBe(true);
  });
});

describe('checkAccess', () => {
  const wl = () => [docs];
  it('白名單裡的檔案可以；正斜線也接受', () => {
    expect(checkAccess(path.join(docs, '報價單.txt'), wl(), appData)).toMatchObject({ ok: true });
    expect(checkAccess(path.join(docs, '報價單.txt').replace(/\\/g, '/'), wl(), appData)).toMatchObject({ ok: true });
  });
  it('還不存在的檔案（要寫的新檔）：看最深一層存在的上層', () => {
    expect(checkAccess(path.join(docs, '新資料夾', '新檔.csv'), wl(), appData)).toMatchObject({ ok: true });
    expect(checkAccess(path.join(outside, '新資料夾', '新檔.csv'), wl(), appData)).toMatchObject({ ok: false });
  });
  it('白名單外面的不行；名稱開頭一樣的資料夾（Docs2）也不行', () => {
    expect(checkAccess(path.join(outside, 'secret.txt'), wl(), appData)).toMatchObject({ ok: false });
    expect(checkAccess(path.join(docs2, 'a.txt'), wl(), appData)).toMatchObject({ ok: false });
  });
  it('用連結繞到白名單外面：不行', () => {
    const r = checkAccess(path.join(docs, 'link-out', 'secret.txt'), wl(), appData);
    expect(r.ok).toBe(false);
  });
  it('「..」繞出去：不行', () => {
    expect(checkAccess(path.join(docs, '..', 'Outside', 'secret.txt'), wl(), appData)).toMatchObject({ ok: false });
  });
  it('App 自己的資料夾就算在授權的資料夾裡也不行', () => {
    const r = checkAccess(path.join(appData, 'secrets.bin'), wl(), appData);
    expect(r).toMatchObject({ ok: false });
    expect(!r.ok && r.reason).toContain('App 自己的資料夾');
  });
  it('助理的資料夾（App 資料夾的 files/ 裡，UI-34）：在白名單裡就可以；App 資料夾的其他地方照樣不行', () => {
    const own = path.join(assistantFilesRoot(appData), 'profile-12345678');
    fs.mkdirSync(own, { recursive: true });
    expect(checkAccess(path.join(own, 'a.txt'), [own], appData)).toMatchObject({ ok: true });
    expect(checkAccess(path.join(appData, 'secrets.bin'), [own, appData], appData)).toMatchObject({ ok: false });
    // 資料夾本身不能刪，裡面的可以（跟授權資料夾一樣）
    expect(checkTrash(own, [own], appData)).toMatchObject({ ok: false });
    expect(checkTrash(path.join(own, 'a.txt'), [own], appData)).toMatchObject({ ok: true });
    // 不用另外授權
    const r = checkFolderToAdd(own, [], appData);
    expect(!r.ok && r.reason).toBe('「profile-12345678」是助理的資料夾，不用另外授權');
  });
  it('相對路徑不行', () => {
    expect(checkAccess('報價單.txt', wl(), appData)).toMatchObject({ ok: false });
  });
  it.runIf(process.platform === 'win32')('8.3 短檔名會展開成真正的名稱', () => {
    const long = path.join(docs, 'averyverylongfoldername');
    fs.mkdirSync(long, { recursive: true });
    expect(realPathDeep(long)).toBe(long);
  });
});

describe('checkTrash', () => {
  it('授權資料夾本身不能刪（結尾多斜線、大小寫不同也一樣），裡面的可以；用其他程式打開不受影響', () => {
    const r = checkTrash(docs2, [docs2], appData);
    expect(!r.ok && r.reason).toBe('「Docs2」是資料夾本身，不能刪除，只能刪它裡面的');
    expect(checkTrash(docs2 + path.sep, [docs2], appData)).toMatchObject({ ok: false });
    if (process.platform === 'win32')
      expect(checkTrash(docs2.toUpperCase(), [docs2], appData)).toMatchObject({ ok: false });
    expect(checkTrash(path.join(docs2, 'a.txt'), [docs2], appData)).toMatchObject({ ok: true });
    expect(checkTrash(path.join(outside, 'secret.txt'), [docs2], appData)).toMatchObject({ ok: false });
    expect(checkAccess(docs2, [docs2], appData)).toMatchObject({ ok: true });
  });
});

describe('checkFolderToAdd', () => {
  it('整個磁碟、系統資料夾、App 自己的資料夾不能加', () => {
    expect(checkFolderToAdd(path.parse(root).root, [], appData)).toMatchObject({ ok: false });
    const sys = process.platform === 'win32' ? process.env.SystemRoot || 'C:\\Windows' : '/usr';
    const r = checkFolderToAdd(sys, [], appData);
    expect(!r.ok && r.reason).toContain('系統資料夾');
    expect(checkFolderToAdd(appData, [], appData)).toMatchObject({ ok: false });
  });
  it('包含 App 自己資料夾的上層（例如家目錄）不能加（09 §24 決定 ①：授權資料夾整個交給助理）', () => {
    const r = checkFolderToAdd(docs, [], appData);
    expect(!r.ok && r.reason).toBe('「Docs」裡面有 App 自己的資料夾，不能授權，請選裡面的資料夾');
    expect(checkFolderToAdd(root, [], appData)).toMatchObject({ ok: false });
    // 旁邊的資料夾、App 資料夾的兄弟資料夾都可以
    expect(checkFolderToAdd(docs2, [], appData)).toMatchObject({ ok: true });
    expect(checkFolderToAdd(path.join(docs, '發票'), [], appData)).toMatchObject({ ok: true });
  });
  it('已經包含在別的授權資料夾裡：提示包含在哪裡', () => {
    const r = checkFolderToAdd(path.join(docs, '發票'), [docs], appData);
    expect(!r.ok && r.reason).toBe('「發票」已經包含在「Docs」裡');
  });
  it('要加的是已授權資料夾的上層：請先移除裡面那個（全面檢查 08E-34）', () => {
    const r = checkFolderToAdd(docs2, [path.join(docs2, '發票')], appData);
    expect(!r.ok && r.reason).toBe('「Docs2」裡面已經有授權的「發票」，請先移除「發票」再加');
  });
  it('一般資料夾可以；檔案不行；不存在不行', () => {
    expect(checkFolderToAdd(outside, [docs], appData)).toMatchObject({ ok: true });
    expect(checkFolderToAdd(path.join(docs, '報價單.txt'), [], appData)).toMatchObject({ ok: false });
    expect(checkFolderToAdd(path.join(root, 'nope'), [], appData)).toMatchObject({ ok: false });
  });
  it('normalizeInput 去掉引號', () => {
    expect(normalizeInput(`"${docs}"`)).toBe(docs);
  });
});
