// 附件（docs/07 §4）：Main 正式檢查（存在、種類、大小、數量、看圖片開關），複製到 App 資料夾的 attachments/<對話ID>/
// 畫面在沙盒裡讀不到檔案，只傳路徑；Agent 讀的是複製好的檔案，原始檔案之後被搬走也不影響舊對話（07 §4.7）
import fs from 'node:fs';
import path from 'node:path';
import {
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_IMAGE_BYTES,
  attachmentKind,
  unsupportedAttachment,
  type AgentChatSendArgs,
} from '@projecta/shared';

export class AttachmentError extends Error {}

/** 對話 ID 的格式（ChatQueue／Main 產生的）：拿來當資料夾名稱前先檢查，避免 ../ 之類 */
export const THREAD_ID_RE = /^thread-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const newThreadId = () => `thread-${crypto.randomUUID()}`;

export const attachmentsDir = (userData: string, threadId: string) => {
  if (!THREAD_ID_RE.test(threadId)) throw new AttachmentError('對話 ID 不正確');
  return path.join(userData, 'attachments', threadId);
};

/** 無條件進位到小數一位：剛好超過上限一點點時，不會顯示成跟上限一樣 */
const MB = (n: number) => `${Number((Math.ceil((n / 1024 / 1024) * 10) / 10).toFixed(1))} MB`;

/** 檢查並複製；任何一個不通過就整則不送（回傳原因給畫面） */
export function prepareAttachments(
  paths: unknown,
  threadId: string,
  userData: string,
  vision: boolean,
): NonNullable<AgentChatSendArgs['attachments']> {
  if (paths === undefined) return [];
  if (!Array.isArray(paths) || paths.some((p) => typeof p !== 'string')) throw new AttachmentError('附件格式不正確');
  if (paths.length > ATTACHMENT_MAX_COUNT) throw new AttachmentError(`一則訊息最多 ${ATTACHMENT_MAX_COUNT} 個附件`);
  const checked = (paths as string[]).map((p) => {
    const name = path.basename(p);
    const kind = attachmentKind(name);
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
    return { src: p, name, kind };
  });
  if (!checked.length) return [];
  const dir = attachmentsDir(userData, threadId);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = Date.now();
  return checked.map((c, i) => {
    // 檔名加上時間和序號，同名的附件不會互相蓋掉；只留安全的字元
    const file = `${stamp}-${i}-${[...c.name].map((ch) => (/[\\/:*?"<>|]/.test(ch) || ch.charCodeAt(0) < 32 ? '_' : ch)).join('')}`;
    const dest = path.join(dir, file);
    fs.copyFileSync(c.src, dest);
    return { path: dest, name: c.name, kind: c.kind, file };
  });
}

/** 刪除對話時，一起刪掉它的附件（07 §4.7） */
export function removeAttachments(userData: string, threadId: string): void {
  if (!THREAD_ID_RE.test(threadId)) return;
  fs.rmSync(attachmentsDir(userData, threadId), { recursive: true, force: true });
}
