// 附件檢查和複製的測試（07 §4）：暫時資料夾
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { attachmentsDir, THREAD_ID_RE } from '@projecta/shared/node';
import { discardCopies, newThreadId, prepareAttachments, removeAttachments } from './attachments.js';

let src: string;
let userData: string;
const tid = newThreadId();
beforeEach(() => {
  src = fs.mkdtempSync(path.join(os.tmpdir(), 'att-src-'));
  userData = fs.mkdtempSync(path.join(os.tmpdir(), 'att-ud-'));
});
/** 畫面送的一個附件（路徑和名稱） */
const file = (name: string, bytes = 10) => {
  const p = path.join(src, name);
  fs.writeFileSync(p, Buffer.alloc(bytes, 1));
  return { path: p, name };
};

describe('附件', () => {
  it('支援的檔案：複製到 attachments/<對話ID>/，名稱和種類都對', async () => {
    const { list: r, copied } = await prepareAttachments(
      [file('報價單.pdf'), file('筆記.txt'), file('圖.png')],
      tid,
      userData,
      true,
    );
    expect(copied).toEqual(r.map((x) => x.path));
    expect(r.map((x) => [x.name, x.kind])).toEqual([
      ['報價單.pdf', 'pdf'],
      ['筆記.txt', 'text'],
      ['圖.png', 'image'],
    ]);
    for (const x of r) {
      expect(fs.existsSync(x.path)).toBe(true);
      expect(path.dirname(x.path)).toBe(attachmentsDir(userData, tid));
    }
  });

  it('不支援的種類、太多、太大、找不到：整則不送，說明原因', async () => {
    await expect(prepareAttachments([file('a.exe')], tid, userData, true)).rejects.toThrow('不支援這種檔案');
    await expect(
      prepareAttachments(
        [1, 2, 3, 4, 5, 6].map((i) => file(`${i}.txt`)),
        tid,
        userData,
        true,
      ),
    ).rejects.toThrow('最多 5 個');
    await expect(prepareAttachments([file('big.png', 5 * 1024 * 1024 + 1)], tid, userData, true)).rejects.toThrow(
      '太大',
    );
    await expect(
      prepareAttachments([{ path: path.join(src, 'nope.pdf'), name: 'nope.pdf' }], tid, userData, true),
    ).rejects.toThrow('找不到');
    await expect(prepareAttachments([path.join(src, 'a.txt')], tid, userData, true)).rejects.toThrow('附件格式不正確');
    expect(fs.existsSync(path.join(userData, 'attachments'))).toBe(false);
  });

  it('模型不看圖片時，圖片被擋下', async () => {
    await expect(prepareAttachments([file('圖.jpg')], tid, userData, false)).rejects.toThrow('不看圖片');
  });

  it('對話 ID 格式不對就不拿來當資料夾名稱', async () => {
    expect(THREAD_ID_RE.test(tid)).toBe(true);
    await expect(prepareAttachments([file('a.txt')], '../../evil', userData, true)).rejects.toThrow('對話 ID 不正確');
    removeAttachments(userData, '..');
    expect(fs.existsSync(userData)).toBe(true);
  });

  it('重試（08B-5）：這個對話資料夾裡的複本直接用，不再複製，名稱照原本的；在新對話重問才複製一份', async () => {
    const [first] = (await prepareAttachments([file('報表.pdf')], tid, userData, true)).list;
    const again = await prepareAttachments([{ path: first!.path, name: first!.name }], tid, userData, true);
    expect(again).toEqual({ list: [first], copied: [] });
    expect(fs.readdirSync(attachmentsDir(userData, tid))).toHaveLength(1);
    const other = newThreadId();
    const moved = await prepareAttachments([{ path: first!.path, name: first!.name }], other, userData, true);
    expect(moved.list[0]).toMatchObject({ name: '報表.pdf', kind: 'pdf' });
    expect(path.dirname(moved.list[0]!.path)).toBe(attachmentsDir(userData, other));
    expect(moved.copied).toEqual([moved.list[0]!.path]);
  });

  it('送不出去：只刪這次新複製的；資料夾空了也刪（重試用的複本留著）', async () => {
    const [kept] = (await prepareAttachments([file('留著.txt')], tid, userData, true)).list;
    const r = await prepareAttachments([{ path: kept!.path, name: kept!.name }, file('新的.txt')], tid, userData, true);
    discardCopies(r.copied, userData, tid);
    expect(fs.readdirSync(attachmentsDir(userData, tid))).toEqual([kept!.file]);
    const other = newThreadId();
    discardCopies((await prepareAttachments([file('b.txt')], other, userData, true)).copied, userData, other);
    expect(fs.existsSync(attachmentsDir(userData, other))).toBe(false);
  });

  it('刪除對話時一起刪附件', async () => {
    await prepareAttachments([file('a.txt')], tid, userData, true);
    removeAttachments(userData, tid);
    expect(fs.existsSync(attachmentsDir(userData, tid))).toBe(false);
  });
});
