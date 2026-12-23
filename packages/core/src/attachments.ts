// 附件（07 §4.6、§4.9）：回答開始時放進 /附件，也放進這則使用者訊息（技術驗證 37）；MCP 工具的圖存進附件資料夾（UI-20）
import path from 'node:path';
import fs from 'node:fs';
import { truncateOutput } from '@mastra/core/workspace';
import {
  attachmentUrl,
  imageMediaType,
  isTable,
  mcpImages,
  movedText,
  readableName,
  SUPPORTED_EXTS,
  type AgentChatSendArgs,
  type AskedWith,
  type AttachmentInfo,
  type UnreadableFile,
} from '@projecta/shared';
import { FILE_BROKEN, readFullText, renderPdfPages, SCANNED_PAGES_SHOWN, type ReadResult } from '@projecta/tools';
import {
  documentNote,
  imageNote,
  pageName,
  READ_MAX_TOKENS,
  READABLE_DIR,
  scannedNote,
  tableNote,
} from './workspace.js';

type UserPart = { type: 'text'; text: string } | { type: 'image'; image: Uint8Array; mediaType: string };
const attr = (v: string) => v.replace(/"/g, '＂');
/** 讀不到的附件：標記的說明用這句開頭，後面是原因（畫面照它寫哪個附件讀不到） */
const UNREADABLE = '無法讀取：';
/** 存在對話紀錄裡的附件標記：開啟舊對話時從這裡還原附件小卡（getThread）；>內容</附件> 是附在訊息裡的文件內容 */
const ATTACHMENT_BLOCK =
  /^<附件 name="([^"]*)" file="([^"]*)" kind="(image|pdf|office|text)"(?: 說明="([^"]*)")?(?:\/>|>[\s\S]*?<\/附件>)\n*/;

/**
 * 一個附件放進 /附件，回傳它在使用者訊息裡的樣子（07 §4.6、§4.9）：
 * - 圖片：標記＋圖片本身
 * - PDF、Office 檔、文字類：標記裡附讀檔工具一次讀得到的量（Mastra 的 truncateOutput，跟 read_file 同一個上限），
 *   放進 /附件 的檔案照 readableName（試算表只有原始檔，說明用 tableNote）
 * - 掃描版 PDF（沒有文字）：每頁畫成圖片放進 /附件，標記＋前幾頁的圖片（技術驗證 39）
 * - 讀不到的：不放，標記的說明寫原因，回答照常進行
 */
async function placeAttachment(a: NonNullable<AgentChatSendArgs['attachments']>[number]): Promise<UserPart[]> {
  const head = `<附件 name="${attr(a.name)}" file="${attr(a.file)}" kind="${a.kind}" 說明="`;
  const unreadable = (reason: string): UserPart[] => [
    { type: 'text', text: `${head}${attr(UNREADABLE + reason)}"/>\n` },
  ];
  const dir = path.join(path.dirname(a.path), READABLE_DIR);
  const name = readableName(a.file);
  /**
   * 原始檔也放進 /附件（圖片、PDF、Office 檔；跟授權資料夾一樣，原始檔和文字都在樹裡，讀文件、讀表直接用樹裡的路徑）。
   * 用硬連結，不多佔磁碟；檔案系統不支援時複製
   */
  const placeOriginal = async () => {
    await fs.promises.mkdir(dir, { recursive: true });
    const dest = path.join(dir, a.file);
    await fs.promises.rm(dest, { force: true });
    await fs.promises.link(a.path, dest).catch(() => fs.promises.copyFile(a.path, dest));
  };
  if (a.kind === 'image') {
    if (!fs.existsSync(a.path)) return unreadable(movedText('檔案'));
    await placeOriginal();
    return [
      { type: 'text', text: `${head}${attr(imageNote(name))}"/>\n` },
      {
        type: 'image',
        image: new Uint8Array(await fs.promises.readFile(a.path)),
        mediaType: imageMediaType(a.path)!,
      },
    ];
  }
  // 壞掉的 PDF、Office 檔會直接丟錯（英文訊息），換成看得懂的原因
  const r: ReadResult = await readFullText(a.path).catch(() => ({ ok: false, reason: FILE_BROKEN }));
  if (!r.ok && r.scanned) {
    const pages = (await renderPdfPages(a.path).catch(() => undefined))?.images;
    if (!pages?.length) return unreadable('這份 PDF 沒有文字，轉成圖片也失敗');
    await placeOriginal();
    for (const [i, png] of pages.entries()) await fs.promises.writeFile(path.join(dir, pageName(a.file, i + 1)), png);
    return [
      { type: 'text', text: `${head}${attr(scannedNote(a.file, pages.length))}"/>\n` },
      ...pages
        .slice(0, SCANNED_PAGES_SHOWN)
        .map((png): UserPart => ({ type: 'image', image: png, mediaType: 'image/png' })),
    ];
  }
  if (!r.ok) return unreadable(r.reason);
  // 文字類：/附件 裡的就是原始內容（同一個檔名）；PDF、Word、簡報：原始檔＋讀出來的文字（.txt）；試算表：只有原始檔（用讀表讀，技術驗證 73）
  const table = isTable(a.file);
  if (a.kind === 'text') await fs.promises.mkdir(dir, { recursive: true });
  else await placeOriginal();
  if (!table) await fs.promises.writeFile(path.join(dir, name), r.text);
  const shown = await truncateOutput(r.text, 0, READ_MAX_TOKENS, 'end');
  const note = table
    ? tableNote(r.text.length, name, shown !== r.text)
    : documentNote(r.text.length, r.pages, name, shown !== r.text);
  // 內容裡如果剛好有結尾標記，換掉，避免把附件和使用者的話混在一起
  return [{ type: 'text', text: `${head}${attr(note)}">\n${shown.replace(/<\/附件>/g, '<\\/附件>')}\n</附件>\n` }];
}

/**
 * 這次的使用者訊息（07 §4.9，技術驗證 37）：附件不分大小、種類，都放進 /附件，也都放進這則訊息，
 * 模型不用自己決定要不要讀（對話有前文時 gemma 常常不讀，技術驗證 35～37）。存進對話紀錄，之後幾輪也看得到。
 * 回答 ID、打 / 指定的 Skill、任務卡記在這則訊息的 metadata（Mastra 原生，跟著訊息存；模型看不到）：
 * 畫面靠回答 ID 對上進行中的回答，重試、接回時從紀錄讀回 Skill 和任務卡
 */
export async function buildUserInput(
  text: string,
  attachments: AgentChatSendArgs['attachments'] = [],
  metadata?: { runId: string; asked?: AskedWith },
) {
  const content: UserPart[] = [];
  for (const a of attachments) content.push(...(await placeAttachment(a)));
  if (text.trim()) content.push({ type: 'text', text });
  return [{ role: 'user' as const, content, ...(metadata ? { metadata } : {}) }];
}

/**
 * MCP 工具回傳的圖片在對話附件資料夾裡的檔名（UI-20、10 §6.3）：工具呼叫的 ID 加第幾張；格式只收附件支援的圖片（同一份清單）。
 * 存檔（工具做完時）和重開對話（只算檔名）都用這一份
 */
export function toolImageFiles(toolCallId: string, result: unknown): { file: string; data: string }[] {
  return mcpImages(result).flatMap((img, i) => {
    const ext = SUPPORTED_EXTS.find((e) => imageMediaType(e) === img.mediaType);
    return ext ? [{ file: `tool-${toolCallId.replace(/[^\w-]/g, '_')}-${i + 1}${ext}`, data: img.data }] : [];
  });
}

/**
 * Mastra 原生的 afterToolCall（技術驗證 81）：工具做完時把 MCP 的圖存進這段對話的附件資料夾，只存一次。
 * 存不了不丟錯（丟錯 Mastra 會把整個工具當成失敗）：只是畫面上沒有那張圖
 */
export function toolImageSaver(dir: string) {
  return ({ output, context }: { output?: unknown; context?: unknown }) => {
    const files = toolImageFiles(String((context as { toolCallId?: unknown })?.toolCallId ?? ''), output);
    try {
      if (files.length) fs.mkdirSync(dir, { recursive: true });
      for (const f of files) fs.writeFileSync(path.join(dir, f.file), Buffer.from(f.data, 'base64'));
    } catch {
      /* 見上面 */
    }
  };
}

/** 這次的使用者訊息（buildUserInput）裡讀不到的附件：跟開啟舊對話同一個拆法 */
export function unreadableIn(input: Awaited<ReturnType<typeof buildUserInput>>): UnreadableFile[] {
  const text = input[0]!.content.map((p) => (p.type === 'text' ? p.text : '')).join('');
  return splitAttachments('', text).attachments.flatMap((a) =>
    a.unreadable !== undefined ? [{ file: a.file ?? '', reason: a.unreadable }] : [],
  );
}

/** 從存下來的使用者訊息拆出附件標記和使用者真正打的字 */
export function splitAttachments(threadId: string, text: string): { text: string; attachments: AttachmentInfo[] } {
  const attachments: AttachmentInfo[] = [];
  let rest = text;
  for (let m = ATTACHMENT_BLOCK.exec(rest); m; m = ATTACHMENT_BLOCK.exec(rest)) {
    const [all, name = '', file = '', kind = 'text', note = ''] = m;
    attachments.push({
      name,
      kind: kind as AttachmentInfo['kind'],
      file,
      ...(kind === 'image' ? { url: attachmentUrl(threadId, file) } : {}),
      ...(note.startsWith(UNREADABLE) ? { unreadable: note.slice(UNREADABLE.length) } : {}),
    });
    rest = rest.slice(all.length);
  }
  return { text: rest, attachments };
}
