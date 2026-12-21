// 附件（docs/07 §4）：Main 正式檢查（存在、種類、大小、數量、看圖片開關），複製到 App 資料夾的 attachments/<對話ID>/
// 畫面在沙盒裡讀不到檔案，只傳路徑和名稱；Agent 讀的是複製好的檔案，原始檔案之後被搬走也不影響舊對話（07 §4.7）。
// 重試時送來的是這個對話資料夾裡的複本：直接用，不再複製，名稱照原本的
import fs from 'node:fs';
import path from 'node:path';
import {
  ATTACHMENT_MAX_COUNT,
  ATTACHMENT_MAX_FILE_BYTES,
  attachmentCopyName,
  mbText,
  ATTACHMENT_MAX_IMAGE_BYTES,
  attachmentKind,
  unsupportedAttachment,
  type AgentChatSendArgs,
  type AttachmentInfo,
  type SendAttachment,
  type ThreadMessage,
  UserError,
} from '@projecta/shared';
import { attachmentsDir, THREAD_ID_RE } from '@projecta/shared/node';

export const newThreadId = () => `thread-${crypto.randomUUID()}`;

const isAttachment = (x: unknown): x is SendAttachment =>
  !!x && typeof (x as SendAttachment).path === 'string' && typeof (x as SendAttachment).name === 'string';

/**
 * 檢查並複製；任何一個不通過就整則不送（回傳原因給畫面）。
 * copied：這次新複製的（送不出去時刪掉；重試直接用的複本不算）
 */
export async function prepareAttachments(
  items: unknown,
  threadId: string,
  userData: string,
  vision: boolean,
): Promise<{ list: NonNullable<AgentChatSendArgs['attachments']>; copied: string[] }> {
  if (items === undefined) return { list: [], copied: [] };
  if (!Array.isArray(items) || !items.every(isAttachment)) throw new UserError('附件格式不正確');
  if (items.length > ATTACHMENT_MAX_COUNT) throw new UserError(`一則訊息最多 ${ATTACHMENT_MAX_COUNT} 個附件`);
  const dir = attachmentsDir(userData, threadId);
  const checked = items.map((a) => {
    const p = a.path;
    // 顯示的名稱只取檔名；種類照檔案本身的副檔名（複本的檔名結尾就是原本的名稱）
    const name = path.basename(a.name) || path.basename(p);
    const kind = attachmentKind(path.basename(p));
    if (!kind) throw new UserError(unsupportedAttachment(name));
    let st: fs.Stats;
    try {
      st = fs.statSync(p);
    } catch {
      throw new UserError(`找不到檔案：${name}`);
    }
    if (!st.isFile()) throw new UserError(`「${name}」不是檔案`);
    const max = kind === 'image' ? ATTACHMENT_MAX_IMAGE_BYTES : ATTACHMENT_MAX_FILE_BYTES;
    if (st.size > max)
      throw new UserError(
        `「${name}」太大（${mbText(st.size)}），${kind === 'image' ? '圖片' : '這種檔案'}最多 ${mbText(max)}`,
      );
    if (kind === 'image' && !vision)
      throw new UserError('目前的模型設定不看圖片：可以到設定頁「助理設定」打開「看圖片」，或換一個能看圖的模型');
    return { src: p, name, kind, mine: path.dirname(path.resolve(p)) === path.resolve(dir) };
  });
  const stamp = Date.now();
  const copied: string[] = [];
  try {
    const list: NonNullable<AgentChatSendArgs['attachments']> = [];
    // 一個一個複製、不擋住 Main（大的附件同步複製時，所有視窗都等它，全面檢查 02-14）
    for (const [i, c] of checked.entries()) {
      if (c.mine) {
        list.push({ path: c.src, name: c.name, kind: c.kind, file: path.basename(c.src) });
        continue;
      }
      const file = attachmentCopyName(stamp, i, c.name);
      const dest = path.join(dir, file);
      await fs.promises.mkdir(dir, { recursive: true });
      try {
        await fs.promises.copyFile(c.src, dest);
      } catch {
        // 系統的錯誤是英文、還有電腦上的路徑：只說是哪個檔案（全面檢查 08E-14）
        throw new UserError(`「${c.name}」複製不了，可能正在被別的程式使用`);
      }
      copied.push(dest);
      list.push({ path: dest, name: c.name, kind: c.kind, file });
    }
    return { list, copied };
  } catch (e) {
    // 複製到一半出錯：前面已經複製的刪掉，不留半套（全面檢查 08E-14）
    discardCopies(copied, userData, threadId);
    throw e;
  }
}

/** 送不出去：刪掉這次新複製的；資料夾空了也一起刪 */
export function discardCopies(copied: string[], userData: string, threadId: string): void {
  for (const f of copied) fs.rmSync(f, { force: true });
  const dir = attachmentsDir(userData, threadId);
  if (fs.existsSync(dir) && !fs.readdirSync(dir).length) fs.rmdirSync(dir);
}

/**
 * 排隊中的訊息這次新複製的附件（全面檢查 08E-29）：排隊中就取消的，提問不會存進紀錄，複本刪掉；
 * 開始回答後提問會存進紀錄（之後重試也用這些複本），不再刪
 */
export class QueuedCopies {
  private readonly runs = new Map<string, { threadId: string; copied: string[] }>();
  constructor(private readonly userData: string) {}
  add(runId: string, threadId: string, copied: string[]): void {
    if (copied.length) this.runs.set(runId, { threadId, copied });
  }
  /** 開始回答了 */
  keep(runId: string): void {
    this.runs.delete(runId);
  }
  /** 排隊中就取消了 */
  discard(runId: string): void {
    const r = this.runs.get(runId);
    if (!r) return;
    this.runs.delete(runId);
    discardCopies(r.copied, this.userData, r.threadId);
  }
}

/** 刪除對話時，一起刪掉它的附件（07 §4.7） */
export function removeAttachments(userData: string, threadId: string): void {
  if (!THREAD_ID_RE.test(threadId)) return;
  fs.rmSync(attachmentsDir(userData, threadId), { recursive: true, force: true });
}

/**
 * 紀錄裡的附件、MCP 工具的圖片補上在附件資料夾的完整路徑（點檔案標籤、圖片開啟用）：開對話、App 重開後補回等確認的回答都用這個。
 * 沒存進紀錄的回答的提問（10 §6.3）也補：重試時再送一次這些附件
 */
export function withAttachmentPaths(msgs: ThreadMessage[], userData: string, threadId: string): ThreadMessage[] {
  if (!THREAD_ID_RE.test(threadId)) return msgs;
  const dir = attachmentsDir(userData, threadId);
  const withPath = (list: AttachmentInfo[]) =>
    list.map((x) => (x.file && x.file === path.basename(x.file) ? { ...x, path: path.join(dir, x.file) } : x));
  return msgs.map((m) => ({
    ...m,
    ...(m.attachments?.length ? { attachments: withPath(m.attachments) } : {}),
    ...(m.parts?.some((p) => p.type === 'tool' && p.images)
      ? { parts: m.parts.map((p) => (p.type === 'tool' && p.images ? { ...p, images: withPath(p.images) } : p)) }
      : {}),
    ...(m.unsaved?.attachments?.length
      ? { unsaved: { ...m.unsaved, attachments: withPath(m.unsaved.attachments) } }
      : {}),
  }));
}
