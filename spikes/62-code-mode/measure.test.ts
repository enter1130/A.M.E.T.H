// 技術驗證 62：Mastra 原生的 Code mode（createCodeMode＋@mastra/quickjs）讓模型寫程式算試算表
// 起因：技術驗證 60、61：問「2016 年的結案率」，模型要自己數 62 列，數錯或想到超過上限（0/3 答對）。
// 做法（只在測試裡加，App 沒改）：
//   - 多一個工具 readTable：把 Office 試算表讀成「欄位名稱 → 值」的列（officeparser 的 AST，第一列當欄位名稱）
//   - 用 Mastra 的 createCodeMode 包成 execute_typescript；程式跑在 QuickJS（WebAssembly），碰不到檔案、網路、系統指令，
//     只能呼叫 external_readTable
//   - Mastra 產生的說明（約 940 字）接在角色設定後面（runInstructions 的 persona，一直都一樣，不影響前綴快取）
// 照使用者那次的流程（MastraService＋ChatQueue、附件、步數上限 20、整理長對話開著）：先附檔問「幫我讀取內容，整理說明」，
//   再問「幫我算一下 2016 年的結案率是多少？」（正確答案 62 張、結案 60 張、96.77%）
// 檔案是使用者的資料：路徑用環境變數 FILE 給，詳細紀錄（含模型寫的程式）只寫到 data/（不進版本控制），out.json 只有數字、工具名稱、答對沒有
// 執行：PowerShell，專案根目錄 $env:FILE='<xlsx 路徑>'; $env:RUNS='2'; npx vitest run -c spikes/62-code-mode/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, it, vi } from 'vitest';
import { createCodeMode, createCodeModeInstructions, createTool } from '@mastra/core/tools';
import { QuickJsCodeModeTransport } from '@mastra/quickjs';
import { z } from 'zod';
import { DEFAULT_PERSONA, type AgentChatSendArgs, type ChatEvent, type LlmConfig } from '@projecta/shared';

type Node = { type: string; text?: string; metadata?: { sheetName?: string; col?: number }; children?: Node[] };

/** 試算表 → 每個工作表的列（第一個有內容的列當欄位名稱；空的、重複的欄位名稱補「第 N 欄」） */
async function readTable(file: string) {
  const { parseOffice } = await import('officeparser');
  const ast = await parseOffice(file, { extractAttachments: false, ocr: false });
  const one = (s: string) => s.replace(/\s*\n\s*/g, ' ').trim();
  const sheets: { name: string; columns: string[]; rows: Record<string, string>[] }[] = [];
  for (const sheet of ast.content as Node[]) {
    if (sheet.type !== 'sheet') continue;
    const rows = (sheet.children ?? []).filter((r) => r.type === 'row');
    const cells = (r: Node) => {
      const out: string[] = [];
      (r.children ?? []).forEach((c, i) => (out[c.metadata?.col ?? i] = one(String(c.text ?? ''))));
      return Array.from(out, (v) => v ?? '');
    };
    const headIdx = rows.findIndex((r) => cells(r).some(Boolean));
    if (headIdx < 0) continue;
    const seen = new Set<string>();
    const columns = cells(rows[headIdx]!).map((h, c) => {
      const name = h && !seen.has(h) ? h : `第 ${c + 1} 欄`;
      seen.add(name);
      return name;
    });
    const body = rows.slice(headIdx + 1).flatMap((r) => {
      const v = cells(r);
      if (!v.some(Boolean)) return [];
      const row: Record<string, string> = {};
      v.forEach((x, c) => x && (row[columns[c] ?? `第 ${c + 1} 欄`] = x));
      return [row];
    });
    sheets.push({ name: sheet.metadata?.sheetName ?? '', columns, rows: body });
  }
  return { sheets };
}

/** readTable 工具：Workspace 路徑 → 真實路徑由 App 的 Workspace 決定 */
function makeReadTable(resolve: (p: string) => string | undefined) {
  return createTool({
    id: 'readTable',
    description: '讀 Excel 試算表（xlsx）：每個工作表的欄位名稱和每一列（欄位名稱 → 值，值都是文字，空的欄位不列）',
    inputSchema: z.object({ path: z.string().describe('Workspace 裡的路徑，例如 /附件/報表.xlsx') }),
    outputSchema: z.object({
      sheets: z.array(
        z.object({ name: z.string(), columns: z.array(z.string()), rows: z.array(z.record(z.string(), z.string())) }),
      ),
    }),
    execute: async ({ path: p }) => {
      const real = resolve(p);
      if (!real) throw new Error(`找不到：${p}`);
      return readTable(real);
    },
  });
}

vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  return {
    ...m,
    createFileTools: (env: Parameters<typeof m.createFileTools>[0]) => {
      const base = m.createFileTools(env);
      // /附件 掛的是 attachments/<對話ID>/fulltext/（只有轉好的 .txt）；原始的 xlsx 在上一層（第 1 次跑時發現，readDocument 也一樣讀不到）
      const resolve = (p: string) => {
        const real = env.fs.resolveAbsolutePath(p.replace(/\.txt$/i, ''));
        if (!real || fs.existsSync(real)) return real;
        const dir = path.dirname(real);
        return path.basename(dir) === 'fulltext' ? path.join(path.dirname(dir), path.basename(real)) : real;
      };
      const { tool: code } = createCodeMode(
        { tools: { readTable: makeReadTable(resolve) }, timeout: 60_000 },
        new QuickJsCodeModeTransport({ memoryLimitMb: 128 }),
      );
      return { ...base, [code.id]: code };
    },
  };
});
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/62-code-mode';
const DATA = path.join(DIR, 'data');
const FILE = String(process.env.FILE ?? '');
const RUNS = Number(process.env.RUNS ?? 2);
const FIRST = '幫我讀取內容，整理說明';
const ASK = '幫我算一下 2016 年的結案率是多少？';
const RIGHT = /96\.77|96\.8/;
/** Code mode 的說明（Mastra 產生，和 App 裡建的工具同一份定義） */
const CM_INSTRUCTIONS = createCodeModeInstructions({ tools: { readTable: makeReadTable(() => undefined) } });

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1).trim().replace(/^"|"$/g, '')];
    }),
);
let url = String(env.MODEL_URL ?? '').replace(/\/+$/, '');
if (!/\/v1$/.test(url)) url += '/v1';
const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: String(env.MODEL_ID).replace(/^[^/]+\//, ''),
  url,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const ok = rows.filter((x) => x.答對).length;
  const avg = (k: string) => Math.round(rows.reduce((a, x) => a + Number(x[k]), 0) / (rows.length || 1));
  fs.writeFileSync(
    `${DIR}/out.json`,
    JSON.stringify(
      {
        正確答案: '96.77%',
        說明字數: CM_INSTRUCTIONS.length,
        摘要: { 答對: `${ok}/${rows.length}`, 平均秒: avg('秒'), 第一題平均秒: avg('第一題秒') },
        每次: rows,
      },
      null,
      2,
    ),
  );
});

it('同一個對話：先整理說明，再問結案率（有 Code mode）', async () => {
  if (!FILE || !fs.existsSync(FILE)) throw new Error('請用 $env:FILE 給試算表的路徑');
  fs.mkdirSync(DATA, { recursive: true });
  for (let n = 1; n <= RUNS; n++) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike62-'));
    const svc = new MastraService({ dataDir });
    const threadId = `t-cm-${n}`;
    const attDir = path.join(dataDir, 'attachments', threadId);
    fs.mkdirSync(attDir, { recursive: true });
    const file = '1-0-sheet.xlsx';
    fs.copyFileSync(FILE, path.join(attDir, file));
    const events: ChatEvent[] = [];
    const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
      runner: svc.runner,
      resumer: svc.resumer,
      describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
    });
    const ask = async (text: string, attach: boolean) => {
      const t0 = Date.now();
      const r = queue.send({
        text,
        threadId,
        resourceId: 'p',
        llm: llm(),
        maxSteps: 20,
        nickname: '測試者',
        assistantName: '',
        // Code mode 的說明接在角色設定後面
        persona: `${DEFAULT_PERSONA}\n\n${CM_INSTRUCTIONS}`,
        folders: [],
        appDataDir: dataDir,
        ...(attach ? { attachments: [{ path: path.join(attDir, file), name: 'sheet.xlsx', kind: 'office', file }] } : {}),
      } as AgentChatSendArgs);
      const mine = () => events.filter((e) => e.runId === r.runId);
      for (let i = 0; i < 24_000 && !mine().some((e) => e.type === 'finish'); i++)
        await new Promise((x) => setTimeout(x, 50));
      if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
      return { ev: mine(), sec: Math.round((Date.now() - t0) / 1000) };
    };
    const first = await ask(FIRST, true);
    const { ev, sec } = await ask(ASK, false);
    const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
    const tools = ev.flatMap((e) =>
      e.type === 'toolCall' ? [{ name: e.toolName, args: e.args }] : e.type === 'toolResult' ? [{ result: e }] : [],
    );
    const firstTools = first.ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : []));
    const fin = ev.find((e) => e.type === 'finish') as { reason?: string } | undefined;
    fs.writeFileSync(
      path.join(DATA, `${threadId}.json`),
      JSON.stringify({ firstSec: first.sec, firstTools, tools, answer, finish: fin }, null, 2),
    );
    const names = tools.flatMap((x) => ('name' in x ? [x.name] : []));
    const row = {
      n,
      第一題秒: first.sec,
      第一題工具: firstTools,
      秒: sec,
      結束: fin?.reason ?? '沒結束',
      答對: RIGHT.test(answer),
      工具: names,
      用了CodeMode: names.includes('execute_typescript'),
    };
    rows.push(row);
    console.log('CM', n, `第一題 ${first.sec}s`, `第二題 ${sec}s`, row.結束, '答對', row.答對, '工具', names.join(','));
  }
}, 3_600_000);
