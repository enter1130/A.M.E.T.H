// 計算（Code mode，技術驗證 62～64、67～71、73）：統計靠模型自己數會數錯（技術驗證 60、61）；多份檔案彙整也要一個一個呼叫工具。
// 用 Mastra 原生的 createCodeMode：模型寫一段 TypeScript，呼叫讀表、讀文件、讀文字檔，在程式裡整理、計算，只回傳結果。
// 找檔案（列出、搜尋、檔案資訊）在外面用 Workspace 的工具，把路徑寫進程式（技術驗證 73）。
// 程式跑在 QuickJS（@mastra/quickjs，WebAssembly）：沒有檔案、網路、系統指令，只能呼叫這裡給的工具（App 不讓模型在電腦上執行指令）
import { stripTypeScriptTypes } from 'node:module';
import { createCodeMode, createCodeModeInstructions, createTool, type CodeModeTransport } from '@mastra/core/tools';
import { QuickJsCodeModeTransport } from '@mastra/quickjs';
import { newQuickJSWASMModuleFromVariant, newVariant, RELEASE_SYNC } from 'quickjs-emscripten';
import { z } from 'zod';
import { attachmentKind, isTable } from '@projecta/shared';
import { fileLocator, readDocumentSpec, type TreeFilesystem } from './files.js';
import { stripBom, tooBig } from './read.js';
// WebAssembly 的型別（只有型別，執行時沒有這個檔）
import type {} from './webassembly.js';

/** 一個工作表：欄位（含各欄的統計）和每一列（欄位名稱 → 值） */
interface Sheet {
  name: string;
  columns: { name: string; filled: number; distinct: number }[];
  rows: Record<string, string>[];
}

type Node = { type: string; text?: string; metadata?: { sheetName?: string; col?: number }; children?: Node[] };

/**
 * 讀 Excel 試算表（xlsx）：officeparser 的 AST（工作表 → 列 → 儲存格），第一個有內容的列當欄位名稱；
 * 空的、重複的欄位名稱用「第 N 欄」。空的儲存格 AST 裡沒有，照儲存格自己的欄號（metadata.col）放。
 * 各欄附上幾列有值、幾種不同的值：每一列都重複帶的統計（例如每月的數字）看得出來（技術驗證 62 選錯欄位）
 */
export async function readTable(file: string): Promise<{ sheets: Sheet[] }> {
  if (!isTable(file)) throw new Error('讀表只讀 Excel 試算表（xlsx）');
  const big = await tooBig(file);
  if (big) throw new Error(big);
  const { parseOffice } = await import('officeparser');
  const ast = await parseOffice(file, { extractAttachments: false, ocr: false }).catch(() => null);
  if (!ast) throw new Error('檔案損壞、有密碼或格式不正確');
  const one = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();
  const sheets: Sheet[] = [];
  for (const sheet of ast.content as Node[]) {
    if (sheet.type !== 'sheet') continue;
    const name = sheet.metadata?.sheetName ?? '';
    const rowNodes = (sheet.children ?? []).filter((r) => r.type === 'row');
    const cells = (r: Node) => {
      const out: string[] = [];
      (r.children ?? []).forEach((c, i) => (out[c.metadata?.col ?? i] = one(String(c.text ?? ''))));
      return Array.from(out, (v) => v ?? '');
    };
    const headIdx = rowNodes.findIndex((r) => cells(r).some(Boolean));
    if (headIdx < 0) {
      sheets.push({ name, columns: [], rows: [] });
      continue;
    }
    const body = rowNodes
      .slice(headIdx + 1)
      .map(cells)
      .filter((v) => v.some(Boolean));
    const head = cells(rowNodes[headIdx]!);
    const width = Math.max(head.length, ...body.map((v) => v.length));
    const seen = new Set<string>();
    const names = Array.from({ length: width }, (_, c) => {
      const h = head[c] ?? '';
      const n = h && !seen.has(h) ? h : `第 ${c + 1} 欄`;
      seen.add(n);
      return n;
    });
    const rows = body.map((v) => {
      const row: Record<string, string> = {};
      v.forEach((x, c) => x && (row[names[c]!] = x));
      return row;
    });
    const columns = names.map((n) => {
      const values = rows.flatMap((r) => (n in r ? [r[n]!] : []));
      return { name: n, filled: values.length, distinct: new Set(values).size };
    });
    sheets.push({ name, columns, rows });
  }
  if (!sheets.length) throw new Error('這個檔案裡沒有工作表');
  return { sheets };
}

/** 給計算工具用的環境（每次回答各自一份）：這次回答的 Workspace 和讀文件工具；沒有授權資料夾也沒有附件時都沒有 */
interface CodeToolEnv {
  workspace?: object;
  readDocument?: unknown;
}

const TableOut = z.object({
  sheets: z.array(
    z.object({
      name: z.string(),
      columns: z.array(z.object({ name: z.string(), filled: z.number(), distinct: z.number() })),
      rows: z.array(z.record(z.string(), z.string())),
    }),
  ),
});

/** readTable 的定義（只在計算的程式裡用，不直接給模型） */
const readTableSpec = {
  id: 'readTable' as const,
  description:
    '讀 Excel 試算表（xlsx）。每個工作表：columns 是每一欄的名稱、幾列有值（filled）、幾種不同的值（distinct）；' +
    'rows 是每一列（欄位名稱 → 值，值都是文字，空的不列）。第一個有內容的列當欄位名稱',
  inputSchema: z.object({ path: z.string() }),
  outputSchema: TableOut,
};

/**
 * readText 的定義（只在計算的程式裡用，不直接給模型）：文字檔的全部內容（Mastra 原生的 filesystem.readFile，拿掉 BOM 跟附件同一個做法）。
 * Workspace 的讀檔工具是給模型分段讀的（加檔名、行號，照 maxOutputTokens 截斷、不會出錯），放在計算裡程式會悄悄少資料
 * （技術驗證 65、67：試算表的文字檔只讀到前面一段，算錯），所以計算裡用這個、不放 Workspace 的讀檔（技術驗證 68）
 */
const readTextSpec = {
  id: 'readText' as const,
  description: '讀文字檔的全部內容（txt、md、csv、json、log 這類）。PDF、Office 檔用 readDocument，試算表用 readTable',
  inputSchema: z.object({ path: z.string() }),
  outputSchema: z.object({ text: z.string() }),
};

/*
 * 計算的程式只能呼叫讀的工具：讀表、讀文件、讀文字檔（Mastra 原生的做法：createCodeMode 的 tools 就是程式能呼叫的全部）。
 * - 找檔案（Workspace 的列出、搜尋、檔案資訊）不放（技術驗證 73）：它們回給人看的文字、會截斷，放在程式裡模型拿去解析、算，
 *   同一個工具又有外面、程式裡兩個入口；拿掉後模型在外面找檔案、把路徑寫進程式，12 題全對、最快
 * - Workspace 的讀檔不放，換成 readText（技術驗證 68）
 * - 會改東西的（寫入、修改、建資料夾、搬移、複製、刪除）、提醒、MCP 不放：程式裡的呼叫沒有工具呼叫編號，確認卡、暫停後接回
 *   沒辦法做（Mastra 的 @mastra/connect 也把要確認的留在外面），模型在外面直接呼叫
 */

type AnyTool = ReturnType<typeof createTool>;

/** 沒有授權資料夾也沒有附件時：同一個定義（說明不變），呼叫時說沒有可讀的 */
const unavailable = <T extends { id: string; description: string; inputSchema: z.ZodType }>(spec: T) =>
  createTool({
    ...spec,
    execute: async () => {
      throw new Error('沒有授權資料夾，也沒有附件');
    },
  });

/**
 * 計算說明最後的例子（技術驗證 83）：完整的樹裡路徑、程式裡只用 external_*。題目跟常見的問法無關（中立），
 * 沒有例子時模型常寫錯路徑、寫 require、在外面叫 external_，再自己改（失敗步驟 7 → 2，時間少約三成）
 */
const CODE_EXAMPLE = `

例子（「附件的訂單.xlsx，每個類別的金額合計」）：路徑用完整的樹裡路徑（附件在 /附件/，授權資料夾的檔案先在外面用 Workspace 的工具找到），程式裡只用上面的 external_* 讀：
const { sheets } = await external_readTable({ path: '/附件/1-0-訂單.xlsx' });
const sum: Record<string, number> = {};
for (const row of sheets[0].rows) sum[row['類別']] = (sum[row['類別']] ?? 0) + (Number(row['金額']) || 0);
return sum;`;

/**
 * 計算的說明（Mastra 產生：用法和每個 external_* 的型別，約 1,600 字，2026-12-11 量；加上例子約 330 字）。
 * 內容固定，放在每次的指示裡，不影響前綴快取（spikes/23）
 */
let instructions: string | undefined;
export function codeModeInstructions(): string {
  instructions ??=
    createCodeModeInstructions({
      tools: {
        readTable: unavailable(readTableSpec),
        readDocument: unavailable(readDocumentSpec),
        readText: unavailable(readTextSpec),
      },
    }) + CODE_EXAMPLE;
  return instructions;
}

/** 程式最多跑多久 */
const CODE_TIMEOUT_MS = 60_000;
/** 程式自己能用的記憶體（QuickJS 的上限，超過時程式得到 out of memory）；要比下面的 WebAssembly 記憶體小，留給 QuickJS 本身 */
const CODE_MEMORY_MB = 128;
/** QuickJS 的 WebAssembly 記憶體：一開始就給 256 MB、不會長大（64 KiB 一頁） */
const CODE_WASM_PAGES = (256 * 1024 * 1024) / 65536;

/**
 * 跑程式的地方：每次執行各自一個 QuickJS 模組，記憶體固定大小，跑完就丟（技術驗證 71）。
 * 預設的模組整個程序共用、記憶體不夠時會長大；quickjs-emscripten（到 0.32.0）在程式執行中長大會漏掉一個 context，
 * 收尾時整個當掉（上游 issue #235、#269，修正的 PR #248 還沒合併）：讀幾 MB 的檔案、幾萬列的試算表、或多次小結果累積都會遇到。
 * 固定大小就不會長大；用完時程式得到 out of memory 的錯誤，不當機。
 * 用的是兩邊官方的選項：quickjs-emscripten 的 wasmMemory、QuickJsCodeModeTransport 的 module。
 * 建立一次約 10 毫秒；沒在跑的時候不佔記憶體（模組丟掉後 V8 回收）。上游修好後這段可以拿掉，直接用 QuickJsCodeModeTransport
 */
const codeTransport: CodeModeTransport = {
  requiresSandbox: false,
  run: async (opts) => {
    const wasmMemory = new WebAssembly.Memory({ initial: CODE_WASM_PAGES, maximum: CODE_WASM_PAGES });
    const module = await newQuickJSWASMModuleFromVariant(newVariant(RELEASE_SYNC, { wasmMemory }));
    return new QuickJsCodeModeTransport({
      module,
      memoryLimitMb: CODE_MEMORY_MB,
      stripTypes: (code) => stripTypeScriptTypes(code),
    }).run(opts);
  },
};

/**
 * 計算工具（execute_typescript，技術驗證 62～64、68、73）：程式可以呼叫讀表、讀文件、讀文字檔，在程式裡整理、計算，只回傳結果。
 * 都用這次回答的 Workspace 的樹裡路徑；沒有 Workspace 時換成說「沒有可讀的」的同名工具。按停止時 Mastra 會中斷程式（工具的 abortSignal）。
 * 拿掉型別用 Node 內建的 stripTypeScriptTypes（QuickJS transport 的 stripTypes 選項）：預設的 ts-blank-space 會多帶一份
 * TypeScript（約 23 MB，打包時排除）；Node 的這個功能還標成實驗性（會印一次警告），Electron 換版時 selftest 會測到
 */
export function createCodeTools(env: CodeToolEnv): Record<string, AnyTool> {
  const ws = env.workspace as { filesystem: TreeFilesystem } | undefined;
  const documentTool = (env.readDocument as AnyTool | undefined) ?? unavailable(readDocumentSpec);
  const tableTool = ws
    ? createTool({
        ...readTableSpec,
        execute: async ({ path: p }) => {
          return readTable(await fileLocator(ws.filesystem)(p));
        },
      })
    : unavailable(readTableSpec);
  const textTool = ws
    ? createTool({
        ...readTextSpec,
        execute: async ({ path: p }) => {
          await fileLocator(ws.filesystem)(p);
          if (await ws.filesystem.isDirectory(p)) throw new Error(`這是資料夾，不是檔案：${p}`);
          if (attachmentKind(p) !== 'text')
            throw new Error(`不是文字檔：${p}（PDF、Office 檔用 readDocument，試算表用 readTable）`);
          return { text: stripBom(String(await ws.filesystem.readFile(p, { encoding: 'utf-8' }))) };
        },
      })
    : unavailable(readTextSpec);
  const { tool } = createCodeMode(
    { tools: { readTable: tableTool, readDocument: documentTool, readText: textTool }, timeout: CODE_TIMEOUT_MS },
    codeTransport,
  );
  return { [tool.id]: tool };
}
