// 計算（Code mode，技術驗證 62～64）：統計靠模型自己數會數錯（技術驗證 60、61）；多份檔案彙整、找檔案也要一個一個呼叫工具。
// 用 Mastra 原生的 createCodeMode：模型寫一段 TypeScript，呼叫讀表、讀文件和 Workspace 的唯讀工具，在程式裡整理、計算，只回傳結果。
// 程式跑在 QuickJS（@mastra/quickjs，WebAssembly）：沒有檔案、網路、系統指令，只能呼叫這裡給的工具（App 不讓模型在電腦上執行指令）
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import os from 'node:os';
import { createCodeMode, createCodeModeInstructions, createTool } from '@mastra/core/tools';
import { createWorkspaceTools, LocalFilesystem, Workspace, WORKSPACE_TOOLS } from '@mastra/core/workspace';
import { QuickJsCodeModeTransport } from '@mastra/quickjs';
import { z } from 'zod';
import { ATTACHMENT_MAX_FILE_BYTES } from '@projecta/shared';
import { STOP_REASON } from './confirm.js';
import { createFileTools, fileLocator, type TreeFilesystem } from './files.js';

/** 一個工作表：欄位（含各欄的統計）和每一列（欄位名稱 → 值） */
export interface Sheet {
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
  if (!/\.xlsx$/i.test(file)) throw new Error('讀表只讀 Excel 試算表（xlsx）');
  const st = await fs.promises.stat(file);
  if (st.size > ATTACHMENT_MAX_FILE_BYTES)
    throw new Error(
      `檔案太大（${(st.size / 1024 / 1024).toFixed(1)} MB），最多 ${ATTACHMENT_MAX_FILE_BYTES / 1024 / 1024} MB`,
    );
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
export interface CodeToolEnv {
  signal: AbortSignal;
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

/** readTable 工具（只在計算的程式裡用，不直接給模型）；env 沒給時只用來產生說明 */
function readTableTool(env?: { locate(treePath: string): Promise<string>; signal: AbortSignal }) {
  return createTool({
    id: 'readTable',
    description:
      '讀 Excel 試算表（xlsx）。每個工作表：columns 是每一欄的名稱、幾列有值（filled）、幾種不同的值（distinct）；' +
      'rows 是每一列（欄位名稱 → 值，值都是文字，空的不列）。第一個有內容的列當欄位名稱',
    inputSchema: z.object({ path: z.string() }),
    outputSchema: TableOut,
    execute: async ({ path: p }) => {
      if (!env) throw new Error('沒有檔案');
      if (env.signal.aborted) throw new Error(STOP_REASON);
      return readTable(await env.locate(p));
    },
  });
}

/**
 * 計算的程式可以呼叫的 Workspace 工具：唯讀的（技術驗證 64）。會改東西的（寫入、修改、建資料夾）和 App 的搬移、複製、刪除、
 * 提醒、MCP 不放：程式裡的呼叫沒有工具呼叫編號，確認卡、暫停後接回沒辦法做（Mastra 的 @mastra/connect 也把要確認的留在外面），
 * 模型在外面直接呼叫
 */
const F = WORKSPACE_TOOLS.FILESYSTEM;
export const CODE_WORKSPACE_TOOLS = [F.READ_FILE, F.LIST_FILES, F.FILE_STAT, F.GREP] as const;

type AnyTool = ReturnType<typeof createTool>;
/** 這次回答的 Workspace（掛載設定不同，泛型也不同；createWorkspaceTools 只看它有的 filesystem） */
type ToolWorkspace = Parameters<typeof createWorkspaceTools>[0];
const pickRead = (all: Record<string, unknown>) =>
  Object.fromEntries(CODE_WORKSPACE_TOOLS.flatMap((k) => (all[k] ? [[k, all[k] as AnyTool]] : [])));

/**
 * 只用來產生說明、補「沒有可讀的」的工具定義：Workspace 工具的型別跟 Workspace 裡有什麼無關，拿一個不會用到的唯讀 Workspace 建
 * （只建工具，不讀也不建資料夾）
 */
let shapes: Promise<{ readDocument: AnyTool; workspace: Record<string, AnyTool> }> | undefined;
function toolShapes() {
  shapes ??= (async () => {
    const ws = new Workspace({
      id: 'code-mode-shapes',
      mounts: { '/x': new LocalFilesystem({ basePath: os.tmpdir(), readOnly: true, instructions: '' }) },
    });
    const readDocument = createFileTools({
      fs: ws.filesystem as unknown as TreeFilesystem,
      signal: new AbortController().signal,
      trash: async () => {},
      track: (_id, p) => p,
    }).readDocument as AnyTool;
    return { readDocument, workspace: pickRead(await createWorkspaceTools(ws as unknown as ToolWorkspace)) };
  })();
  return shapes;
}

/** 沒有授權資料夾也沒有附件時：同一個名稱、同樣的型別（說明不變），呼叫時說沒有可讀的 */
const unavailable = (t: AnyTool) =>
  createTool({
    id: t.id,
    description: t.description,
    inputSchema: t.inputSchema,
    outputSchema: t.outputSchema,
    execute: async () => {
      throw new Error('沒有授權資料夾，也沒有附件');
    },
  });

/**
 * 計算的說明（Mastra 產生：用法和每個 external_* 的型別，約 4,100 字）。內容固定，放在每次的指示裡，不影響前綴快取（spikes/23）
 */
let instructions: Promise<string> | undefined;
export function codeModeInstructions(): Promise<string> {
  instructions ??= toolShapes().then((s) =>
    createCodeModeInstructions({ tools: { readTable: readTableTool(), readDocument: s.readDocument, ...s.workspace } }),
  );
  return instructions;
}

/** 程式最多跑多久、用多少記憶體 */
const CODE_TIMEOUT_MS = 60_000;
const CODE_MEMORY_MB = 128;

/**
 * 計算工具（execute_typescript，技術驗證 62～64）：程式可以呼叫讀表、讀文件和 Workspace 的唯讀工具，在程式裡整理、計算，只回傳結果。
 * Workspace 工具用 Mastra 原生的 createWorkspaceTools（這次回答的 Workspace；Code mode 執行時也會把它帶進去）；
 * 沒有 Workspace 時換成說「沒有可讀的」的同名工具。按停止時 Mastra 會中斷程式（工具的 abortSignal）。
 * 拿掉型別用 Node 內建的 stripTypeScriptTypes（QuickJS transport 的 stripTypes 選項）：預設的 ts-blank-space 會多帶一份
 * TypeScript（約 23 MB，打包時排除）；Node 的這個功能還標成實驗性（會印一次警告），Electron 換版時 selftest 會測到
 */
export async function createCodeTools(env: CodeToolEnv): Promise<Record<string, AnyTool>> {
  const s = await toolShapes();
  const ws = env.workspace as (ToolWorkspace & { filesystem: TreeFilesystem }) | undefined;
  const workspace = ws
    ? pickRead(await createWorkspaceTools(ws))
    : Object.fromEntries(Object.entries(s.workspace).map(([k, t]) => [k, unavailable(t)]));
  const readDocument = (env.readDocument as AnyTool | undefined) ?? unavailable(s.readDocument);
  const readTable = ws
    ? readTableTool({ locate: fileLocator(ws.filesystem), signal: env.signal })
    : unavailable(readTableTool());
  const { tool } = createCodeMode(
    { tools: { readTable, readDocument, ...workspace }, timeout: CODE_TIMEOUT_MS },
    new QuickJsCodeModeTransport({ memoryLimitMb: CODE_MEMORY_MB, stripTypes: (code) => stripTypeScriptTypes(code) }),
  );
  return { [tool.id]: tool };
}
