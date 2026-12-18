// 讀存好的對話（03 §2.3 threads.get）：Mastra 資料庫裡的訊息轉成畫面的格式；回答收尾、接回也用這裡讀訊息
import type { Memory } from '@mastra/memory';
import {
  attachmentUrl,
  protectCurrency,
  type AnswerTiming,
  type AskedWith,
  type AttachmentInfo,
  type ThreadMessage,
  type ThreadPart,
} from '@projecta/shared';
import { splitAttachments, toolImageFiles } from './attachments.js';
import { classifyError } from './errors.js';
import { toolResultForScreen } from './translate.js';

/** 停止的回答最後加的標記（存進資料庫；畫面、側欄顯示時拿掉） */
export const STOPPED_MARK = '（已停止）';

/** 記在 metadata 的一步：放回時排在 after 那一步後面；沒有前一步時看前面有沒有文字 */
export interface HiddenTool {
  toolCallId: string;
  toolName: string;
  args: unknown;
  result?: unknown;
  /** 串流裡前一個工具呼叫的 ID（任何工具） */
  after: string | null;
  /** 這一步之前已經有回答文字 */
  afterText: boolean;
}

type DbPart = {
  type: string;
  toolInvocation?: {
    toolCallId?: string;
    toolName?: string;
    state?: string;
    args?: unknown;
    result?: unknown;
    errorText?: string;
    /** 執行前的確認（Mastra 原生）：使用者拒絕時 state 是 output-denied，原因在這裡 */
    approval?: { approved?: boolean; reason?: string };
  };
  text?: string;
  reasoning?: string;
  details?: { text?: string }[];
  error?: { message?: string; statusCode?: number };
  /** Mastra 的 data-* 標記（例如整理之前的對話結束：data-om-observation-end 的 durationMs） */
  data?: { durationMs?: number };
};
export type DbMessage = {
  id: string;
  role: string;
  createdAt: Date | string;
  content: { parts?: DbPart[]; content?: string; metadata?: Record<string, unknown> };
};

const WRITE_FILE = 'mastra_workspace_write_file';
/**
 * 那一步存好的檔案在哪（回答裡的檔案標籤）：記在回答的時間裡（`timing.steps[id].file`，2026-12-18 起）。
 * 改版前存的回答沒記，位置在 Mastra 寫入檔案的回傳文字「(resolved to …)」裡（只有絕對路徑才有）：讀紀錄時照舊取出來，畫面只認 file
 */
function fileOf(part: Extract<ThreadPart, { type: 'tool' }>, timing: AnswerTiming | undefined): string | undefined {
  const saved = timing?.steps?.[part.toolCallId]?.file;
  if (saved || part.isError || part.toolName !== WRITE_FILE || typeof part.result !== 'string') return saved;
  return / \(resolved to (.+)\)$/m.exec(part.result.split('\n')[0] ?? '')?.[1];
}

/** Mastra 存進回答的「整理之前的對話」結束標記（觀察記憶；反思也是這個） */
const ORGANIZE_END = 'data-om-observation-end';

/**
 * 收尾要的訊息：只讀 from 之後的（Mastra 原生的 dateRange，在資料庫篩選，技術驗證 41）。
 * 沒有 from（改版前就暫停的回答，暫存裡沒記開始時間）讀整段
 */
export async function messagesSince(memory: Memory, threadId: string, resourceId: string, from?: number) {
  const { messages } = await memory.recall({
    threadId,
    resourceId,
    perPage: false,
    ...(from !== undefined ? { filter: { dateRange: { start: new Date(from) } } } : {}),
  });
  return messages as unknown as DbMessage[];
}

/** 存好的訊息 → 畫面的對話（使用者的話、回答照順序的 parts），同一個回答的合成一則 */
export function toThreadMessages(threadId: string, messages: DbMessage[]): ThreadMessage[] {
  const shown = (messages as unknown as DbMessage[]).filter((m) => m.role === 'user' || m.role === 'assistant');
  // 同一個回答（暫停前、接回後 Mastra 各存一則）：用回答 ID 對起來，合成一則顯示（09 §21 決定 ⑤）
  const runIds = shown.map((m) => (m.role === 'assistant' ? String(m.content.metadata?.runId ?? '') : ''));
  const merged = mergeSameRun(
    shown.map((m) => {
      const parts = m.content.parts ?? [];
      const stopped = m.content.metadata?.stopped === true;
      const err = parts.find((p) => p.type === 'error')?.error;
      const att = m.role === 'user' ? splitAttachments(threadId, textOf(m)) : undefined;
      const msg: ThreadMessage = {
        id: m.id,
        role: m.role as 'user' | 'assistant',
        text: att ? att.text : stopped ? textOf(m).replace(STOPPED_MARK, '') : textOf(m),
        createdAt: new Date(m.createdAt).toISOString(),
      };
      if (att?.attachments.length) msg.attachments = att.attachments;
      const asked = m.content.metadata?.asked as AskedWith | undefined;
      if (m.role === 'user' && asked) msg.asked = asked;
      const runId = m.content.metadata?.runId;
      if (typeof runId === 'string' && runId) msg.runId = runId;
      if (stopped) msg.stopped = true;
      const tm = m.content.metadata?.timing as (AnswerTiming & { thinkSec?: number }) | undefined;
      // 改版前的回答只記了第一段思考（thinkSec）：轉成只有一個數字的清單，畫面只認清單（UI-21）
      if (m.role === 'assistant' && tm) {
        const { thinkSec, ...rest } = tm;
        msg.timing = thinkSec && !rest.thinkSecs ? { ...rest, thinkSecs: [thinkSec] } : rest;
      }
      // 回答一律照順序列出文字、思考、工具、整理（10 §2、UI-16）：只有文字的回答也一樣，畫面只認這一種
      const hiddenTools = (m.content.metadata?.hiddenTools ?? []) as HiddenTool[];
      if (m.role === 'assistant') {
        const ordered: ThreadPart[] = [];
        for (const p of parts) {
          if (p.type === 'text' && p.text)
            ordered.push({ type: 'text', text: stopped ? p.text.replace(STOPPED_MARK, '') : p.text });
          else if (p.type === 'reasoning') {
            // 連在一起的思考算一段（跟回答當下畫面上、Agent 記秒數的分法一樣，UI-21）
            const text = p.reasoning ?? p.details?.map((d) => d.text ?? '').join('') ?? '';
            const prev = ordered.at(-1);
            if (prev?.type === 'reasoning') prev.text += text;
            else ordered.push({ type: 'reasoning', text });
          }
          // 整理之前的對話：Mastra 存的結束標記就在整理的位置（回答中途整理也是），秒數用它的 durationMs；失敗的沒有結束標記
          else if (p.type === ORGANIZE_END)
            ordered.push({ type: 'organize', sec: Math.max(1, Math.round((p.data?.durationMs ?? 0) / 1000)) });
          else if (p.type === 'tool-invocation' && p.toolInvocation) {
            const ti = p.toolInvocation;
            // Mastra 存的狀態：output-error＋errorText 是失敗（找不到工具、丟出錯誤），output-denied＋原因是拒絕或停止；
            // 畫面的樣子跟回答當下一樣（translate.ts 的 toolResultForScreen）
            const done = ti.state !== 'output-error' && ti.state !== 'output-denied';
            const toolCallId = String(ti.toolCallId ?? '');
            const images: AttachmentInfo[] = done
              ? toolImageFiles(toolCallId, ti.result).map(({ file }) => ({
                  name: file,
                  kind: 'image',
                  file,
                  url: attachmentUrl(threadId, file),
                }))
              : [];
            ordered.push({
              type: 'tool',
              toolCallId,
              toolName: String(ti.toolName ?? ''),
              args: ti.args ?? {},
              ...toolResultForScreen(
                ti.state === 'output-error'
                  ? { error: String(ti.errorText ?? ti.result ?? '') }
                  : ti.state === 'output-denied'
                    ? { declined: ti.approval?.reason ?? '' }
                    : { ok: ti.result },
              ),
              ...(images.length ? { images } : {}),
            });
          }
        }
        // Mastra 沒存的工具放回原本的位置：前一個工具後面；沒有前一個時，看它之前有沒有文字
        for (const h of hiddenTools) {
          const part: ThreadPart = {
            type: 'tool',
            toolCallId: h.toolCallId,
            toolName: h.toolName,
            args: h.args,
            ...(h.result !== undefined ? toolResultForScreen({ ok: h.result }) : { isError: false }),
          };
          const prev = h.after ? ordered.findIndex((x) => x.type === 'tool' && x.toolCallId === h.after) : -1;
          const firstText = ordered.findIndex((x) => x.type === 'text');
          const lead = ordered.findIndex((x) => x.type !== 'reasoning');
          const at =
            prev >= 0 ? prev + 1 : h.afterText && firstText >= 0 ? firstText + 1 : lead >= 0 ? lead : ordered.length;
          ordered.splice(at, 0, part);
        }
        msg.parts = ordered.filter((x) => x.type !== 'text' || x.text.trim());
      }
      // 錯誤：Mastra 存的原始錯誤重新分類；Mastra 沒存的由收尾記在 metadata（已經分類過）
      const noted = m.content.metadata?.error as ThreadMessage['error'];
      if (err && tm?.reason !== 'length') {
        const c = classifyError(err);
        msg.error = { category: c.category, message: c.message };
      } else if (m.role === 'assistant' && noted?.category) msg.error = noted;
      return msg;
    }),
    runIds,
  );
  // 檔案標籤的位置放在那一步上：合成一則之後才看得到整個回答的時間（暫停前那一段的步驟，時間記在接回後那則）
  for (const m of merged)
    for (const p of m.parts ?? []) {
      if (p.type !== 'tool') continue;
      const file = fileOf(p, m.timing);
      if (file) p.file = file;
    }
  return merged;
}

/**
 * 連續兩則回答是同一個回答 ID（暫停等確認前、接回後 Mastra 各存一則，09 §21 決定 ⑤）：合成一則。
 * 照順序接起來（文字、思考、步驟）；id、時間、停止、錯誤用後面那則（畫面的「結束」提示接在最後那則）
 */
export function mergeSameRun(msgs: ThreadMessage[], runIds: string[]): ThreadMessage[] {
  const out: ThreadMessage[] = [];
  const outRun: string[] = [];
  msgs.forEach((m, i) => {
    const run = runIds[i] ?? '';
    const prev = out.at(-1);
    if (!prev || !run || prev.role !== 'assistant' || m.role !== 'assistant' || outRun.at(-1) !== run) {
      out.push(m);
      outRun.push(run);
      return;
    }
    const merged: ThreadMessage = {
      ...m,
      text: [prev.text, m.text].filter((x) => x.trim()).join('\n\n'),
      parts: [...(prev.parts ?? []), ...(m.parts ?? [])],
    };
    out[out.length - 1] = merged;
  });
  return out;
}

/** 拿掉數學寫法（側欄是純文字，顯示不了公式）；價格的 $ 先保護起來（跟畫面顯示同一套規則） */
function withoutMath(text: string): string {
  return protectCurrency(text)
    .replace(/(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$/g, ' ')
    .replace(/(?<!\\)\$[^$\n]+?(?<!\\)\$/g, ' ')
    .replace(/\\\$/g, '$')
    .replace(/ {2,}/g, ' ');
}

/** 側欄的回答開頭：拿掉 Markdown 符號（粗體、標題、程式碼、表格），換行變空格 */
export function plainText(md: string): string {
  return withoutMath(md)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*\|?[-:| ]+\|[-:| ]*$/gm, ' ')
    .replace(/[*_`#>|]+/g, '')
    .replace(/^\s*[-+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function textOf(m: DbMessage): string {
  const parts = m.content.parts ?? [];
  const t = parts
    .filter((p) => p.type === 'text')
    .map((p) => p.text ?? '')
    .join('');
  return t || (typeof m.content.content === 'string' ? m.content.content : '');
}
