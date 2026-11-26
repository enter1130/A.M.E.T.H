// 本機檔案的 9 個工具（docs/07 §3.1）
// 每個路徑先檢查（轉成真正的位置、在白名單裡、不是禁止的地方，07 §3.3）；需確認、危險的先問使用者（approval）
// 多個項目的工具（搬移、複製、刪除）每處理完一個就檢查停止，檔案不會停在搬到一半（05）
import fs from 'node:fs';
import path from 'node:path';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { checkAccess } from '@projecta/shared/node';
import { kindOf, readText } from './read.js';

export type ToolLevel = 'safe' | 'confirm' | 'danger';
export type GateResult = 'allow' | 'allowAlways' | 'deny' | 'stopped';

/** 這次回答給工具用的環境（每次回答各自一份；白名單、App 資料夾由 Main 隨 chat.send 附上） */
export interface FileToolEnv {
  folders: readonly string[];
  appDataDir: string;
  signal: AbortSignal;
  /** 需確認 / 危險：問使用者 */
  ask(a: {
    toolCallId: string;
    toolName: string;
    args: unknown;
    level: ToolLevel;
    reason: string;
  }): Promise<GateResult>;
  /** 移到資源回收筒：請 Main 代做（03 §3.7 files.trash） */
  trash(paths: string[]): Promise<void>;
  /** 執行中的工具（按停止時，回答要等它們真的結束） */
  track<T>(toolCallId: string, p: Promise<T>): Promise<T>;
}

export const TOOL_LEVELS: Record<string, ToolLevel> = {
  getAuthorizedFolders: 'safe',
  listFolder: 'safe',
  searchFiles: 'safe',
  readFile: 'safe',
  fileInfo: 'safe',
  createFolder: 'confirm',
  moveFiles: 'confirm',
  copyFiles: 'confirm',
  writeTextFile: 'confirm',
  deleteFiles: 'danger',
};

/** 畫面上的工具名稱（10 §2） */
export const TOOL_LABELS: Record<string, string> = {
  getAuthorizedFolders: '查看授權資料夾',
  listFolder: '列出資料夾',
  searchFiles: '搜尋檔案',
  readFile: '讀取檔案',
  fileInfo: '檔案資訊',
  createFolder: '建立資料夾',
  moveFiles: '搬移',
  copyFiles: '複製',
  writeTextFile: '寫入文字檔',
  deleteFiles: '刪除',
};

const SEARCH_MAX_SCANNED = 5_000;
const SEARCH_MAX_RESULTS = 100;
const SEARCH_MAX_DEPTH = 8;
const CONTENT_SEARCH_MAX_BYTES = 2 * 1024 * 1024;
const LIST_MAX = 200;

class ToolFail extends Error {}
const fail = (reason: string): never => {
  throw new ToolFail(reason);
};
const slash = (p: string) => p.split(path.sep).join('/');
/** 檔案系統的錯誤代碼（ENOENT 等）換成看得懂的訊息，附上是哪個路徑；模型才知道是路徑錯了還是別的原因（2026-11-26） */
function fsError(e: unknown): string {
  const err = e as NodeJS.ErrnoException;
  const p = err?.path ? slash(err.path) : '';
  switch (err?.code) {
    case 'ENOENT':
      return `找不到這個檔案或資料夾：${p}`;
    case 'EACCES':
    case 'EPERM':
      return `沒有權限存取：${p}`;
    case 'EISDIR':
      return `這是資料夾，不是檔案：${p}`;
    case 'ENOTDIR':
      return `這不是資料夾：${p}`;
    case 'EBUSY':
      return `檔案正在被其他程式使用：${p}`;
    case 'EEXIST':
      return `已經存在：${p}`;
    default:
      return `執行失敗：${String(err?.code ?? err?.message ?? e)}`;
  }
}
const toolCallIdOf = (ctx: unknown) => String((ctx as { agent?: { toolCallId?: string } })?.agent?.toolCallId ?? '');
const iso = (d: Date) => d.toISOString();

export function createFileTools(env: FileToolEnv) {
  const access = (p: string) => {
    const r = checkAccess(p, env.folders, env.appDataDir);
    return r.ok ? r.real : fail(r.reason);
  };
  /** 包一層：檢查停止、問使用者、記下執行中、錯誤變成給 LLM 的結果（工具失敗不中斷回答，05） */
  const run = async <T>(name: string, ctx: unknown, args: unknown, reason: string | null, body: () => Promise<T>) => {
    if (env.signal.aborted) return { error: '使用者已停止' };
    const level = TOOL_LEVELS[name] ?? 'confirm';
    if (level !== 'safe') {
      const d = await env.ask({ toolCallId: toolCallIdOf(ctx), toolName: name, args, level, reason: reason ?? name });
      if (d === 'stopped') return { error: '使用者已停止' };
      if (d === 'deny') return { error: '使用者拒絕了這個操作，沒有執行' };
    }
    try {
      return await env.track(toolCallIdOf(ctx), body());
    } catch (e) {
      return { error: e instanceof ToolFail ? e.message : fsError(e) };
    }
  };

  const PathIn = z.string().describe('完整路徑，例如 C:/Users/me/Documents/報價單.pdf（可以用正斜線）');

  return {
    // 授權資料夾：模型要知道時自己查，不放在每次的指示裡（05「三層」，2026-11-26）
    getAuthorizedFolders: createTool({
      id: 'getAuthorizedFolders',
      description:
        '查看使用者授權的資料夾。檔案工具只能用在這些資料夾和裡面的子資料夾；回答跟授權資料夾有關的問題前，先呼叫這個工具。',
      inputSchema: z.object({}),
      execute: (input, ctx) =>
        run('getAuthorizedFolders', ctx, input, null, async () => ({
          authorizedFolders: env.folders.map(slash),
          ...(env.folders.length ? {} : { howToAddFolders: '使用者可以到設定頁「授權資料夾」加入資料夾' }),
        })),
    }),

    listFolder: createTool({
      id: 'listFolder',
      description:
        '列出資料夾裡的檔案和子資料夾（名稱、類型、大小、修改時間）。只能用在使用者授權的資料夾；不知道授權了哪些資料夾時，先呼叫 getAuthorizedFolders。',
      inputSchema: z.object({ path: PathIn }),
      execute: (input, ctx) =>
        run('listFolder', ctx, input, null, async () => {
          const dir = access(input.path);
          const entries = await fs.promises.readdir(dir, { withFileTypes: true });
          const items = [];
          for (const e of entries.slice(0, LIST_MAX)) {
            const st = await fs.promises.lstat(path.join(dir, e.name)).catch(() => null);
            items.push({
              name: e.name,
              type: e.isDirectory() ? 'folder' : e.isSymbolicLink() ? 'link' : 'file',
              size: st?.size ?? null,
              modified: st ? iso(st.mtime) : null,
            });
          }
          return {
            path: dir,
            total: entries.length,
            items,
            ...(entries.length > LIST_MAX ? { note: `只列出前 ${LIST_MAX} 個` } : {}),
          };
        }),
    }),

    searchFiles: createTool({
      id: 'searchFiles',
      description:
        '在授權的資料夾（含子資料夾）裡搜尋檔案：依檔名包含的文字、副檔名、修改日期；文字檔可以搜尋內容。最多回傳 100 筆。不知道授權了哪些資料夾時，先呼叫 getAuthorizedFolders。',
      inputSchema: z.object({
        folder: PathIn,
        nameContains: z.string().optional(),
        extensions: z.array(z.string()).optional().describe('例如 ["pdf", "csv"]'),
        modifiedAfter: z.string().optional().describe('ISO 日期，例如 2026-10-01'),
        modifiedBefore: z.string().optional(),
        contentContains: z.string().optional().describe('只搜尋文字類檔案的內容'),
      }),
      execute: (input, ctx) =>
        run('searchFiles', ctx, input, null, async () => {
          const root = access(input.folder);
          const exts = input.extensions?.map((x) => '.' + x.replace(/^\./, '').toLowerCase());
          const after = input.modifiedAfter ? Date.parse(input.modifiedAfter) : NaN;
          const before = input.modifiedBefore ? Date.parse(input.modifiedBefore) : NaN;
          const name = input.nameContains?.toLowerCase();
          const results: { path: string; size: number; modified: string }[] = [];
          let scanned = 0;
          const walk = async (dir: string, depth: number): Promise<void> => {
            if (
              depth > SEARCH_MAX_DEPTH ||
              results.length >= SEARCH_MAX_RESULTS ||
              scanned >= SEARCH_MAX_SCANNED ||
              env.signal.aborted
            )
              return;
            const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
            for (const e of entries) {
              if (results.length >= SEARCH_MAX_RESULTS || scanned >= SEARCH_MAX_SCANNED) return;
              const full = path.join(dir, e.name);
              if (e.isSymbolicLink()) continue; // 不跟著連結走（可能連到白名單外）
              if (e.isDirectory()) {
                await walk(full, depth + 1);
                continue;
              }
              scanned++;
              if (name && !e.name.toLowerCase().includes(name)) continue;
              if (exts && !exts.includes(path.extname(e.name).toLowerCase())) continue;
              const st = await fs.promises.stat(full).catch(() => null);
              if (!st) continue;
              if (!isNaN(after) && st.mtimeMs < after) continue;
              if (!isNaN(before) && st.mtimeMs > before) continue;
              if (input.contentContains) {
                if (kindOf(full) !== 'text' || st.size > CONTENT_SEARCH_MAX_BYTES) continue;
                const text = await fs.promises.readFile(full, 'utf8').catch(() => '');
                if (!text.toLowerCase().includes(input.contentContains.toLowerCase())) continue;
              }
              results.push({ path: full, size: st.size, modified: iso(st.mtime) });
            }
          };
          await walk(root, 0);
          return {
            results,
            ...(results.length >= SEARCH_MAX_RESULTS || scanned >= SEARCH_MAX_SCANNED
              ? { note: '結果太多，只列出一部分，請把條件縮小' }
              : {}),
          };
        }),
    }),

    readFile: createTool({
      id: 'readFile',
      description: '讀取檔案內容。支援文字類（txt、md、csv、json、log）和 PDF 的文字；超過 30,000 字會截斷。',
      inputSchema: z.object({ path: PathIn }),
      execute: (input, ctx) =>
        run('readFile', ctx, input, null, async () => {
          const file = access(input.path);
          const r = await readText(file);
          if (!r.ok) return fail(r.reason);
          return {
            path: file,
            content: r.text,
            ...(r.truncated ? { note: `內容已截斷：只有前 30,000 字（共 ${r.truncated.originalLength} 字）` } : {}),
            ...(r.pages ? { pages: r.pages } : {}),
          };
        }),
    }),

    fileInfo: createTool({
      id: 'fileInfo',
      description: '檔案或資料夾的資訊：大小、建立和修改日期。',
      inputSchema: z.object({ path: PathIn }),
      execute: (input, ctx) =>
        run('fileInfo', ctx, input, null, async () => {
          const p = access(input.path);
          const st = await fs.promises.stat(p);
          return {
            path: p,
            type: st.isDirectory() ? 'folder' : 'file',
            size: st.size,
            created: iso(st.birthtime),
            modified: iso(st.mtime),
          };
        }),
    }),

    createFolder: createTool({
      id: 'createFolder',
      description: '建立新資料夾。App 會在執行前跳出確認卡讓使用者允許或拒絕，你直接呼叫即可，不要先用文字詢問。',
      inputSchema: z.object({ path: PathIn }),
      execute: (input, ctx) =>
        run('createFolder', ctx, input, `建立資料夾「${path.basename(input.path)}」`, async () => {
          const p = access(input.path);
          await fs.promises.mkdir(p, { recursive: true });
          return { created: p };
        }),
    }),

    moveFiles: createTool({
      id: 'moveFiles',
      description:
        '搬移或改名檔案。to 可以是資料夾（搬進去）或新的完整路徑（改名）。不會覆蓋已經存在的檔案。App 會在執行前跳出確認卡讓使用者允許或拒絕，你直接呼叫即可，不要先用文字詢問。',
      inputSchema: z.object({ items: z.array(z.object({ from: PathIn, to: PathIn })).min(1) }),
      execute: (input, ctx) =>
        run('moveFiles', ctx, input, `搬移 ${input.items.length} 個項目`, () => eachItem(input.items, 'move')),
    }),

    copyFiles: createTool({
      id: 'copyFiles',
      description:
        '複製檔案。to 可以是資料夾（複製進去）或新的完整路徑。不會覆蓋已經存在的檔案。App 會在執行前跳出確認卡讓使用者允許或拒絕，你直接呼叫即可，不要先用文字詢問。',
      inputSchema: z.object({ items: z.array(z.object({ from: PathIn, to: PathIn })).min(1) }),
      execute: (input, ctx) =>
        run('copyFiles', ctx, input, `複製 ${input.items.length} 個項目`, () => eachItem(input.items, 'copy')),
    }),

    writeTextFile: createTool({
      id: 'writeTextFile',
      description:
        '建立文字檔（例如匯出 CSV、存一份清單）；檔案已經存在時要 overwrite 才會覆寫。存好後，回答裡會顯示檔案讓使用者點開。App 會在執行前跳出確認卡讓使用者允許或拒絕，你直接呼叫即可，不要先用文字詢問。',
      inputSchema: z.object({
        path: PathIn,
        content: z.string(),
        overwrite: z.boolean().optional().describe('檔案已經存在時要不要覆寫，預設不覆寫'),
      }),
      execute: (input, ctx) =>
        run(
          'writeTextFile',
          ctx,
          { path: input.path, overwrite: !!input.overwrite, length: input.content.length },
          `寫入「${path.basename(input.path)}」`,
          async () => {
            const p = access(input.path);
            if (!input.overwrite && fs.existsSync(p))
              return fail(`「${path.basename(p)}」已經存在；要覆寫請把 overwrite 設成 true`);
            await fs.promises.mkdir(path.dirname(p), { recursive: true });
            // CSV 加上 BOM，Excel 打開中文才不會變亂碼
            const body =
              path.extname(p).toLowerCase() === '.csv' && !input.content.startsWith('\uFEFF')
                ? '\uFEFF' + input.content
                : input.content;
            await fs.promises.writeFile(p, body, 'utf8');
            return { savedFile: p, bytes: Buffer.byteLength(body) };
          },
        ),
    }),

    deleteFiles: createTool({
      id: 'deleteFiles',
      description:
        '刪除檔案或資料夾：移到資源回收筒（macOS 是垃圾桶），不會永久刪除。App 會在執行前跳出確認卡讓使用者允許或拒絕，你直接呼叫即可，不要先用文字詢問。',
      inputSchema: z.object({ paths: z.array(PathIn).min(1) }),
      execute: (input, ctx) =>
        run('deleteFiles', ctx, input, `刪除 ${input.paths.length} 個項目（移到資源回收筒）`, async () => {
          const done: string[] = [];
          const errors: string[] = [];
          for (const [i, raw] of input.paths.entries()) {
            if (env.signal.aborted)
              return {
                done,
                errors,
                stopped: true,
                note: `使用者停止：已刪除 ${done.length} 個，剩 ${input.paths.length - i} 個沒刪`,
              };
            try {
              const p = access(raw);
              if (!fs.existsSync(p)) throw new ToolFail(`找不到 ${p}`);
              await env.trash([p]);
              done.push(p);
            } catch (e) {
              errors.push(e instanceof ToolFail ? e.message : `${raw}：${(e as Error).message}`);
            }
          }
          return { done, errors };
        }),
    }),
  };

  /** 搬移 / 複製：一個一個來，每做完一個就檢查停止 */
  async function eachItem(items: { from: string; to: string }[], mode: 'move' | 'copy') {
    const done: { from: string; to: string }[] = [];
    const errors: string[] = [];
    for (const [i, it] of items.entries()) {
      if (env.signal.aborted)
        return {
          done,
          errors,
          stopped: true,
          note: `使用者停止：已${mode === 'move' ? '搬' : '複製'} ${done.length} 個，剩 ${items.length - i} 個沒${mode === 'move' ? '搬' : '複製'}`,
        };
      try {
        const from = access(it.from);
        let to = access(it.to);
        if (!fs.existsSync(from)) throw new ToolFail(`找不到 ${from}`);
        if (fs.existsSync(to) && fs.statSync(to).isDirectory()) to = access(path.join(to, path.basename(from)));
        if (fs.existsSync(to)) throw new ToolFail(`「${to}」已經存在，沒有覆蓋`);
        await fs.promises.mkdir(path.dirname(to), { recursive: true });
        if (mode === 'copy') await fs.promises.cp(from, to, { recursive: true, errorOnExist: true, force: false });
        else {
          try {
            await fs.promises.rename(from, to);
          } catch (e) {
            // 不同磁碟：先複製再刪掉原本的
            if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
            await fs.promises.cp(from, to, { recursive: true, errorOnExist: true, force: false });
            await fs.promises.rm(from, { recursive: true });
          }
        }
        done.push({ from, to });
      } catch (e) {
        errors.push(
          e instanceof ToolFail
            ? e.message
            : `${it.from}：${String((e as NodeJS.ErrnoException).code ?? (e as Error).message)}`,
        );
      }
    }
    return { done, errors };
  }
}
