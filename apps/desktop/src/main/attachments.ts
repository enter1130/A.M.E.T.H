// 附件（docs/07 §4）：Main 正式檢查（存在、種類、大小、數量、看圖片開關），複製到 App 資料夾的 attachments/<對話ID>/
// 畫面在沙盒裡讀不到檔案，只傳路徑和名稱；Agent 讀的是複製好的檔案，原始檔案之後被搬走也不影響舊對話（07 §4.7）。
// 重試時送來的是這個對話資料夾裡的複本：直接用，不再複製，名稱照原本的
import fs from 'node:fs';
import path from 'node:path';
import {
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_IMAGE_BYTES,
  attachmentKind,
  unsupportedAttachment,
  type AgentChatSendArgs,
  type SendAttachment,
} from '@projecta/shared';
import { attachmentsDir, THREAD_ID_RE } from '@projecta/shared/node';

export class AttachmentError extends Error {}

export const newThreadId = () => `thread-${crypto.randomUUID()}`;

/** 無條件進位到小數一位：剛好超過上限一點點時，不會顯示成跟上限一樣 */
const MB = (n: number) => `${Number((Math.ceil((n / 1024 / 1024) * 10) / 10).toFixed(1))} MB`;

const isAttachment = (x: unknown): x is SendAttachment =>
  !!x && typeof (x as SendAttachment).path === 'string' && typeof (x as SendAttachment).name === 'string';

/**
 * 檢查並複製；任何一個不通過就整則不送（回傳原因給畫面）。
 * copied：這次新複製的（送不出去時刪掉；重試直接用的複本不算）
 */
export function prepareAttachments(
  items: unknown,
  threadId: string,
  userData: string,
  vision: boolean,
): { list: NonNullable<AgentChatSendArgs['attachments']>; copied: string[] } {
  if (items === undefined) return { list: [], copied: [] };
  if (!Array.isArray(items) || !items.every(isAttachment)) throw new AttachmentError('附件格式不正確');
  if (items.length > ATTACHMENT_MAX_COUNT) throw new AttachmentError(`一則訊息最多 ${ATTACHMENT_MAX_COUNT} 個附件`);
  const dir = attachmentsDir(userData, threadId);
  const checked = items.map((a) => {
    const p = a.path;
    // 顯示的名稱只取檔名；種類照檔案本身的副檔名（複本的檔名結尾就是原本的名稱）
    const name = path.basename(a.name) || path.basename(p);
    const kind = attachmentKind(path.basename(p));
    if (!kind) throw new AttachmentError(unsupportedAttachment(name));
    let st: fs.Stats;
    try {
      st = fs.statSync(p);
    } catch {
      throw new AttachmentError(`找不到檔案：${name}`);
    }
    if (!st.isFile()) throw new AttachmentError(`「${name}」不是檔案`);
    const max = kind === 'image' ? ATTACHMENT_MAX_IMAGE_BYTES : ATTACHMENT_MAX_FILE_BYTES;
    if (st.size > max)
      throw new AttachmentError(
        `「${name}」太大（${MB(st.size)}），${kind === 'image' ? '圖片' : '這種檔案'}最多 ${MB(max)}`,
      );
    if (kind === 'image' && !vision)
      throw new AttachmentError('目前的模型設定不看圖片：可以到設定頁「助理設定」打開「看圖片」，或換一個能看圖的模型');
    return { src: p, name, kind, mine: path.dirname(path.resolve(p)) === path.resolve(dir) };
  });
  const stamp = Date.now();
  const copied: string[] = [];
  const list = checked.map((c, i) => {
    if (c.mine) return { path: c.src, name: c.name, kind: c.kind, file: path.basename(c.src) };
    // 檔名加上時間和序號，同名的附件不會互相蓋掉；只留安全的字元
    const file = `${stamp}-${i}-${[...c.name].map((ch) => (/[\\/:*?"<>|]/.test(ch) || ch.charCodeAt(0) < 32 ? '_' : ch)).join('')}`;
    const dest = path.join(dir, file);
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(c.src, dest);
    copied.push(dest);
    return { path: dest, name: c.name, kind: c.kind, file };
  });
  return { list, copied };
}

/** 送不出去：刪掉這次新複製的；資料夾空了也一起刪 */
export function discardCopies(copied: string[], userData: string, threadId: string): void {
  for (const f of copied) fs.rmSync(f, { force: true });
  const dir = attachmentsDir(userData, threadId);
  if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
}

/** 刪除對話時，一起刪掉它的附件（07 §4.7） */
export function removeAttachments(userData: string, threadId: string): void {
  if (!THREAD_ID_RE.test(threadId)) return;
  fs.rmSync(attachmentsDir(userData, threadId), { recursive: true, force: true });
}
