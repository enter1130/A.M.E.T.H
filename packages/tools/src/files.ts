// App 的檔案工具（docs/07 §3.1 第 8～11 項、09 §24）：Mastra Workspace 沒附的搬移、複製、刪除（進回收筒）、讀文件（PDF、Office 檔轉文字）
// 讀、寫、列出、搜尋用 Workspace 原生的工具；這裡也用同一個 Workspace 的 filesystem、同一棵樹的路徑（/下載/…），不是另一套檔案存取
// 需確認、危險的先問使用者（Mastra 原生的執行前確認，09 §21）；多個項目的工具每處理完一個就檢查停止，檔案不會停在搬到一半（05）
import path from 'node:path';
import { createTool } from '@mastra/core/tools';
import type { WorkspaceFilesystem } from '@mastra/core/workspace';
import { z } from 'zod';
import { toolCallIdOf, type Describe } from './confirm.js';
import { DOCUMENT_CHARS_PER_CALL, markPage, readPages, renderPdfPages, SCANNED_PAGES_SHOWN } from './read.js';
import { errText } from '@projecta/shared';

/** Workspace 的 filesystem（mounts 組成的 CompositeFilesystem）：這裡用到的原生方法 */
export type TreeFilesystem = WorkspaceFilesystem & {
  resolveAbsolutePath(p: string): string | undefined;
  isDirectory(p: string): Promise<boolean>;
  getFilesystemForPath?(p: string): { readOnly?: boolean } | undefined;
};

/** 這次回答給工具用的環境（每次回答各自一份） */
export interface FileToolEnv {
  /** 這次回答的 Workspace 的 filesystem（09 §24） */
  fs: TreeFilesystem;
  signal: AbortSignal;
  /** 移到資源回收筒：請 Main 代做（03 §3.7 files.trash），給真實路徑，Main 自己再檢查 */
  trash(realPaths: string[]): Promise<void>;
  /** 執行中的工具（按停止時，回答要等它們真的結束） */
  track<T>(toolCallId: string, p: Promise<T>): Promise<T>;
}

/**
 * 樹裡的檔案 → 真實路徑（讀文件、讀表要自己開檔案；Mastra 原生的 exists、resolveAbsolutePath）。
 * 找不到只說樹裡的路徑，不帶電腦上的真實路徑（2026-12-10：原本直接丟 ENOENT，模型看不懂、也露出真實路徑）
 */
export function fileLocator(fs: TreeFilesystem) {
  return async (p: string): Promise<string> => {
    if (await fs.exists(p).catch(() => false)) {
      const real = fs.resolveAbsolutePath(p);
      if (real) return real;
    }
    throw new Error(`找不到：${p}`);
  };
}

/**
 * 執行前要問的（07 §3.2）：搬移、複製是需確認，刪除是危險；讀文件不問。
 * 問不問、確認卡都由 Mastra 原生的 requireToolApproval 處理（core 的 approval.ts），工具自己不問
 */
export const fileToolAsk: Describe = (toolName, args) => {
  const a = (args ?? {}) as { items?: unknown[]; paths?: unknown[] };
  const n = (list?: unknown[]) => (Array.isArray(list) ? list.length : 0);
  if (toolName === 'moveFiles') return { level: 'confirm', reason: `搬移 ${n(a.items)} 個項目` };
  if (toolName === 'copyFiles') return { level: 'confirm', reason: `複製 ${n(a.items)} 個項目` };
  if (toolName === 'deleteFiles') return { level: 'danger', reason: `刪除 ${n(a.paths)} 個項目（移到資源回收筒）` };
  return undefined;
};

const PathIn = z.string().describe('Workspace 裡的路徑，例如 /下載/報價單.pdf');

/** 讀文件的定義（名稱、說明、輸入）：計算的說明、沒有檔案時的同名工具也用這一份（不另外建 Workspace） */
export const readDocumentSpec = {
  id: 'readDocument' as const,
  description: `讀 PDF 和 Office 檔（docx、xlsx、pptx），文字檔不用這個讀。簡報一張投影片一頁、試算表一個工作表一頁。從 page 那一頁開始，一次回傳最多 ${DOCUMENT_CHARS_PER_CALL.toLocaleString()} 字的整頁內容（掃描檔一次 ${SCANNED_PAGES_SHOWN} 頁），還有後面的，結果的 next 會告訴你下一次怎麼讀。`,
  inputSchema: z.object({
    path: PathIn,
    page: z.number().int().min(1).optional().describe('從第幾頁開始讀，預設第 1 頁'),
    offset: z.number().int().min(0).optional().describe('一頁太長、結果叫你接著讀同一頁時才用：從那一頁的第幾個字開始'),
  }),
};

class ToolFail extends Error {}
/** 整個資料夾一層一層複製到一半被停止：複製了幾個檔案 */
class Stopped extends Error {
  constructor(readonly files: number) {
    super('stopped');
  }
}
const fail = (reason: string): never => {
  throw new ToolFail(reason);
};

/**
 * 多個項目的結果：一個都沒做成就是失敗（丟錯：畫面那一步是紅色、模型不會當成做好了）；
 * 部分成功回做好的和失敗的（2026-12-04 使用者實測：搬移全部失敗，畫面卻打勾）
 */
function outcome<T>(done: T[], errors: string[]) {
  if (!done.length && errors.length) fail(errors.join('；'));
  return { done, errors };
}

export function createFileTools(env: FileToolEnv) {
  const { fs } = env;
  /**
   * 包一層：記下執行中（按停止時回答要等它真的結束）。失敗就丟錯（Mastra 標準：錯誤原因交給模型、那一步記成失敗，回答不中斷，05；
   * 技術驗證 66）。執行前的確認、已經停止就不執行，都在 Mastra 那一層（core 的 approval.ts）
   */
  const run = <T>(ctx: unknown, body: () => Promise<T>) => env.track(toolCallIdOf(ctx), body());
  /** 樹裡的路徑 → 真實路徑（Mastra 原生的 resolveAbsolutePath；沒掛上去、跑出去的是 undefined） */
  const real = (p: string) => fs.resolveAbsolutePath(p) ?? fail(`不在授權資料夾裡：${p}`);
  const locate = fileLocator(fs);

  const Items = z.object({ items: z.array(z.object({ from: PathIn, to: PathIn })).min(1) });
  const CONFIRM_NOTE = 'App 會在執行前跳出確認卡讓使用者允許或拒絕，你直接呼叫即可，不要先用文字詢問。';

  // 會改東西的（搬移、複製、刪除）：整棵樹都唯讀（只有 /附件）時不給，跟 Mastra 自己的寫入工具一樣（看 filesystem.readOnly）
  const writeTools = {
    moveFiles: createTool({
      id: 'moveFiles',
      description: `搬移或改名檔案、資料夾。to 可以是資料夾（搬進去）或新的路徑（改名）。不會覆蓋已經存在的。${CONFIRM_NOTE}`,
      inputSchema: Items,
      execute: (input, ctx) => run(ctx, () => eachItem(input.items, 'move')),
    }),

    copyFiles: createTool({
      id: 'copyFiles',
      description: `複製檔案、資料夾。to 可以是資料夾（複製進去）或新的路徑。不會覆蓋已經存在的。${CONFIRM_NOTE}`,
      inputSchema: Items,
      execute: (input, ctx) => run(ctx, () => eachItem(input.items, 'copy')),
    }),

    deleteFiles: createTool({
      id: 'deleteFiles',
      description: `刪除檔案或資料夾：移到資源回收筒（macOS 是垃圾桶），不會永久刪除。${CONFIRM_NOTE}`,
      inputSchema: z.object({ paths: z.array(PathIn).min(1) }),
      execute: (input, ctx) =>
        run(ctx, async () => {
          const done: string[] = [];
          const errors: string[] = [];
          for (const [i, p] of input.paths.entries()) {
            if (env.signal.aborted)
              return {
                done,
                errors,
                stopped: true,
                note: `使用者停止：已刪除 ${done.length} 個，剩 ${input.paths.length - i} 個沒刪`,
              };
            try {
              // 唯讀的（/附件）不能刪：跟 Mastra 自己的寫入檢查看同一個屬性
              if (fs.getFilesystemForPath?.(p)?.readOnly) fail(`唯讀，不能刪除：${p}`);
              if (!(await fs.exists(p))) fail(`找不到：${p}`);
              await env.trash([real(p)]);
              done.push(p);
            } catch (e) {
              errors.push(errText(e));
            }
          }
          return outcome(done, errors);
        }),
    }),
  };

  return {
    ...(fs.readOnly ? {} : writeTools),
    readDocument: createTool({
      ...readDocumentSpec,
      execute: (input, ctx) =>
        run(ctx, async () => {
          const file = await locate(input.path);
          const from = input.page ?? 1;
          const r = await readPages(file);
          if (!r.ok && r.scanned) return scanned(input.path, file, from);
          if (!r.ok) return fail(r.reason);
          return textPages(input.path, r.pages, from, input.offset ?? 0);
        }),
      // 掃描檔的頁面圖片：照 Workspace read_file 讀圖片的原生格式（AI SDK 的 content：文字＋media），
      // 之後跟 read_file 的圖片同一條路送給模型（core 的 tool-output.ts）
      toModelOutput: (out: unknown) => {
        const { images, ...rest } = (out ?? {}) as { images?: unknown };
        if (!Array.isArray(images)) return undefined;
        return {
          type: 'content',
          value: [
            { type: 'text', text: JSON.stringify(rest) },
            ...(images as string[]).map((data) => ({ type: 'media', data, mediaType: 'image/png' })),
          ],
        };
      },
    }),
  };

  /**
   * 有文字的 PDF、Office 檔：從 from 頁的第 offset 字起，整頁為單位放到 DOCUMENT_CHARS_PER_CALL 字以內，後面的告訴模型從哪裡接著讀。
   * 一頁就超過的（很少見）切在上限，下次用 page＋offset 讀同一頁後面的：不然整個結果超過送給模型的上限會被截掉，
   * 連「從哪裡接著讀」也一起不見（2026-12-08 稽核發現）
   */
  function textPages(treePath: string, pages: string[], from: number, offset: number) {
    if (from > pages.length) return fail(`這份文件只有 ${pages.length} 頁`);
    if (offset && offset >= pages[from - 1]!.length) return fail(`第 ${from} 頁只有 ${pages[from - 1]!.length} 字`);
    const parts: string[] = [];
    let size = 0;
    let to = from - 1;
    let next: string | undefined;
    while (to < pages.length) {
      const text = to === from - 1 ? pages[to]!.slice(offset) : pages[to]!;
      // 頁與頁之間空一行（2 個字）也算進去
      const part = (parts.length ? '\n\n' : '') + markPage(to + 1, text);
      if (size + part.length <= DOCUMENT_CHARS_PER_CALL) {
        parts.push(part);
        size += part.length;
        to++;
        continue;
      }
      if (parts.length) {
        next = `後面的用 page: ${to + 1} 再讀`;
        break;
      }
      // 這一頁一次放不下：放到上限，下次從這一頁後面的字接著讀
      // （只會發生在第一頁：parts 是空的）
      const room = DOCUMENT_CHARS_PER_CALL - markPage(to + 1, '').length;
      parts.push(markPage(to + 1, text.slice(0, room)));
      const at = offset + room;
      next = `這一頁太長（共 ${pages[to]!.length} 字），讀到第 ${at} 字，後面的用 page: ${to + 1}, offset: ${at} 再讀`;
      break;
    }
    const last = parts.length ? from - 1 + parts.length : from;
    return {
      path: treePath,
      pages: pages.length,
      // 「從哪裡接著讀」放在內容前面：萬一結果被截，這句還在
      ...(next ? { next: `第 ${from === last ? from : `${from}～${last}`} 頁（共 ${pages.length} 頁），${next}` } : {}),
      content: parts.join(''),
    };
  }

  /** 掃描版 PDF（沒有文字）：從 from 頁起畫成圖片（07 §4.2，技術驗證 39） */
  async function scanned(treePath: string, file: string, from: number) {
    const r = await renderPdfPages(file, { from, count: SCANNED_PAGES_SHOWN }).catch(() => undefined);
    if (!r) return fail('這份 PDF 沒有文字，轉成圖片也失敗');
    if (!r.images.length) return fail(`這份 PDF 只有 ${r.pages} 頁`);
    const to = from + r.images.length - 1;
    return {
      path: treePath,
      pages: r.pages,
      content:
        `掃描檔，沒有文字，第 ${from === to ? from : `${from}～${to}`} 頁轉成圖片（共 ${r.pages} 頁）` +
        (to < r.pages ? `，後面的用 page: ${to + 1} 再讀` : ''),
      images: r.images.map((png) => Buffer.from(png).toString('base64')),
    };
  }

  /**
   * 整個資料夾跨授權資料夾（Mastra 的 copyFile 跨資料夾只讀寫一個檔，遇到資料夾失敗；1.87、1.89 都一樣，2026-12-15 使用者決定補上）：
   * 用 Workspace 原生的 readdir、mkdir、copyFile 一層一層複製，每複製一個檔案就檢查停止。回傳複製了幾個檔案
   */
  async function copyTree(from: string, to: string, files = { n: 0 }): Promise<number> {
    await fs.mkdir(to, { recursive: true });
    for (const e of await fs.readdir(from)) {
      if (env.signal.aborted) throw new Stopped(files.n);
      const a = path.posix.join(from, e.name);
      const b = path.posix.join(to, e.name);
      if (e.type === 'directory') await copyTree(a, b, files);
      else {
        await fs.copyFile(a, b, { overwrite: false });
        files.n++;
      }
    }
    return files.n;
  }

  /**
   * 搬移 / 複製：一個一個來，每做完一個就檢查停止；用 Workspace 原生的 moveFile / copyFile。
   * 整個資料夾跨授權資料夾用 copyTree；搬移是全部複製完才刪掉原本的（中途停止、失敗時原本的都還在）
   */
  async function eachItem(items: { from: string; to: string }[], mode: 'move' | 'copy') {
    const verb = mode === 'move' ? '搬' : '複製';
    const done: { from: string; to: string }[] = [];
    const errors: string[] = [];
    for (const [i, it] of items.entries()) {
      if (env.signal.aborted)
        return {
          done,
          errors,
          stopped: true,
          note: `使用者停止：已${verb} ${done.length} 個，剩 ${items.length - i} 個沒${verb}`,
        };
      // 實際的目的地（to 是資料夾時放進去）：停止時的說明也用
      let to = it.to;
      try {
        if (!(await fs.exists(it.from))) fail(`找不到：${it.from}`);
        to = (await fs.isDirectory(it.to)) ? path.posix.join(it.to, path.posix.basename(it.from)) : it.to;
        if (await fs.exists(to)) fail(`「${to}」已經存在，沒有覆蓋`);
        const across = fs.getFilesystemForPath?.(it.from) !== fs.getFilesystemForPath?.(to);
        if (across && (await fs.isDirectory(it.from))) {
          if (mode === 'move' && fs.getFilesystemForPath?.(it.from)?.readOnly) fail(`唯讀，不能搬移：${it.from}`);
          await copyTree(it.from, to);
          if (mode === 'move') await fs.rmdir(it.from, { recursive: true });
        } else if (mode === 'copy') await fs.copyFile(it.from, to, { overwrite: false, recursive: true });
        else await fs.moveFile(it.from, to, { overwrite: false });
        done.push({ from: it.from, to });
      } catch (e) {
        if (e instanceof Stopped)
          return {
            done,
            errors,
            stopped: true,
            note:
              `使用者停止：「${it.from}」${verb}到一半，已複製 ${e.files} 個檔案到「${to}」` +
              (mode === 'move' ? '，原本的資料夾還在' : '') +
              (items.length - i - 1 ? `；剩 ${items.length - i - 1} 個沒${verb}` : ''),
          };
        errors.push(`${it.from}：${errText(e)}`);
      }
    }
    return outcome(done, errors);
  }
}
