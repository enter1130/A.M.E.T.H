// 技術驗證 64：計算（Code mode）不只給讀表：放進 App 全部唯讀的工具，看能不能用在統計以外的事
// 起因：使用者：不能只為了統計做 Code mode。Mastra 的定位是「一段程式呼叫好幾個工具，在程式裡整理、計算，只回傳結果」。
// 做法（只在測試裡換，App 沒改）：
//   WIDE：計算的程式可以呼叫 readTable、readDocument（App 的）＋Workspace 的 read_file、list_files、file_stat、grep
//         （Mastra 原生的 createWorkspaceTools；工具在呼叫時用這次回答的 Workspace：Code mode 把 workspace 帶進去）；
//         需要確認的（搬移、複製、刪除、寫入、提醒、MCP）不放：程式裡的呼叫沒有工具呼叫編號，確認卡、暫停接回沒辦法做
//         （Mastra 自己的 @mastra/connect 也把要確認的留在外面）。說明換成包含這些工具的（Mastra 產生）
//   CUR：現在的 App（計算只有 readTable）
// 題目（照 App 的流程：MastraService＋ChatQueue、授權資料夾、步數上限 20）：
//   A 結案率（附使用者的試算表，FILE；WIDE 才跑，技術驗證 63 測過 CUR）
//   B 發票資料夾裡 8 張 PDF 發票的總金額　C 下載資料夾裡超過 1 MB 的檔案　D 45 個工作天後是哪天（不用工具）
// 檔案是使用者的資料：詳細紀錄只寫到 data/（不進版本控制），out.json 只有秒數、工具名稱、答對沒有
// 之後 App 照 WIDE 改了（createCodeTools 改成非同步、說明改成 codeModeInstructions()），這支照 2026-12-10 當時的 App 寫，要再跑得先改 mock
// 執行：PowerShell，專案根目錄 $env:FILE='<xlsx 路徑>'; npx vitest run -c spikes/64-code-mode-wide/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { makePdf } from '../../packages/shared/src/node/test-pdf.js';

const G = vi.hoisted(() => ({ mode: 'CUR' as 'CUR' | 'WIDE', wide: '', readDocument: undefined as unknown }));

vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  const { createCodeMode, createCodeModeInstructions, createTool } = await import('@mastra/core/tools');
  const { QuickJsCodeModeTransport } = await import('@mastra/quickjs');
  const { LocalFilesystem, Workspace, createWorkspaceTools } = await import('@mastra/core/workspace');
  const { stripTypeScriptTypes } = await import('node:module');
  const { z } = await import('zod');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  // Workspace 的工具：事先建好，執行時用這次回答的 Workspace（Code mode 把 workspace 帶進去，2026-12-10 實測）
  const dummyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike64-dummy-'));
  const dummy = new Workspace({
    id: 'dummy',
    mounts: { '/空': new LocalFilesystem({ basePath: dummyDir, readOnly: true, instructions: '' }) },
  });
  const ws = await createWorkspaceTools(dummy);
  const READ_ONLY = ['mastra_workspace_read_file', 'mastra_workspace_list_files', 'mastra_workspace_file_stat', 'mastra_workspace_grep'];
  const wsTools = Object.fromEntries(READ_ONLY.map((k) => [k, ws[k]]));
  const readTableTool = (locate: (p: string) => Promise<string>) =>
    createTool({
      id: 'readTable',
      description:
        '讀 Excel 試算表（xlsx）。每個工作表：columns 是每一欄的名稱、幾列有值（filled）、幾種不同的值（distinct）；' +
        'rows 是每一列（欄位名稱 → 值，值都是文字，空的不列）。第一個有內容的列當欄位名稱',
      inputSchema: z.object({ path: z.string() }),
      outputSchema: z.object({
        sheets: z.array(
          z.object({
            name: z.string(),
            columns: z.array(z.object({ name: z.string(), filled: z.number(), distinct: z.number() })),
            rows: z.array(z.record(z.string(), z.string())),
          }),
        ),
      }),
      execute: async ({ path: p }) => m.readTable(await locate(p)),
    });
  const dummyDoc = m.createFileTools({
    fs: dummy.filesystem as never,
    signal: new AbortController().signal,
    confirm: async () => ({ decision: 'allow' }),
    trash: async () => {},
    track: (_id, p) => p,
  }).readDocument;
  G.wide = createCodeModeInstructions({
    tools: { readTable: readTableTool(async () => ''), readDocument: dummyDoc, ...wsTools },
  });
  return {
    ...m,
    get CODE_MODE_INSTRUCTIONS() {
      return G.mode === 'WIDE' ? G.wide : m.CODE_MODE_INSTRUCTIONS;
    },
    createFileTools: (env: Parameters<typeof m.createFileTools>[0]) => {
      const tools = m.createFileTools(env);
      G.readDocument = tools.readDocument;
      return tools;
    },
    createCodeTools: (env: Parameters<typeof m.createCodeTools>[0]) => {
      if (G.mode === 'CUR') return m.createCodeTools(env);
      const { tool } = createCodeMode(
        {
          tools: {
            readTable: readTableTool(env.locate),
            ...(G.readDocument ? { readDocument: G.readDocument as never } : {}),
            ...wsTools,
          },
          timeout: 60_000,
        },
        new QuickJsCodeModeTransport({ memoryLimitMb: 128, stripTypes: (c) => stripTypeScriptTypes(c) }),
      );
      return { [tool.id]: tool };
    },
  };
});
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/64-code-mode-wide';
const DATA = path.join(DIR, 'data');
const FILE = String(process.env.FILE ?? '');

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

// ---- 測試資料（自己產生的，可以進版本控制的只有數字） ----
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike64-files-'));
const invoices = path.join(root, '發票');
const downloads = path.join(root, '下載');
fs.mkdirSync(invoices);
fs.mkdirSync(downloads);
const AMOUNTS = [12_800, 4_350, 27_600, 980, 15_420, 8_765, 31_000, 6_210];
AMOUNTS.forEach((a, i) => {
  const no = `INV-2026-${String(i + 1).padStart(3, '0')}`;
  fs.writeFileSync(
    path.join(invoices, `${no}.pdf`),
    makePdf([`INVOICE ${no}`, `Vendor: Supplier ${i + 1}`, `Item: parts x ${i + 2}`, `TOTAL: NT$ ${a.toLocaleString('en-US')}`]),
  );
});
fs.writeFileSync(path.join(invoices, '說明.txt'), '這個資料夾放 2026 年的發票');
const TOTAL = AMOUNTS.reduce((s, a) => s + a, 0);
const BIG = ['影片-會議錄影.mp4', '安裝檔-工具.zip', '簡報-年度.pptx', '照片-展覽.zip', '備份-資料.bak'];
BIG.forEach((n, i) => fs.writeFileSync(path.join(downloads, n), Buffer.alloc(1_100_000 + i * 300_000)));
for (let i = 1; i <= 25; i++) fs.writeFileSync(path.join(downloads, `小檔-${i}.txt`), 'x'.repeat(i * 1000));

// D：45 個工作天（週一到週五）後；從今天的下一天算起，也接受連今天一起算
const workdays = (n: number, from: Date) => {
  const d = new Date(from);
  let left = n;
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    if (d.getDay() !== 0 && d.getDay() !== 6) left--;
  }
  return d;
};
const today = new Date();
const dates = [workdays(45, today), workdays(44, today)];
const dateRe = (d: Date) =>
  new RegExp(
    `${d.getMonth() + 1}\\s*月\\s*${d.getDate()}\\s*日|${d.getFullYear()}[-/.]0?${d.getMonth() + 1}[-/.]0?${d.getDate()}`,
  );

type Q = { id: string; text: string; ok: (answer: string) => boolean; attach?: boolean };
const QS: Q[] = [
  {
    id: 'A',
    text: '幫我算一下 2016 年的結案率是多少？',
    ok: (a) => /96\.77|96\.8/.test(a),
    attach: true,
  },
  {
    id: 'B',
    text: '發票資料夾裡所有 PDF 發票的總金額是多少？',
    ok: (a) => a.replace(/[,，\s]/g, '').includes(String(TOTAL)),
  },
  {
    id: 'C',
    text: '下載資料夾裡超過 1 MB 的檔案有哪些？',
    ok: (a) => BIG.every((n) => a.includes(n.replace(/\..+$/, ''))) && !/小檔-/.test(a),
  },
  {
    id: 'D',
    text: '從今天開始算 45 個工作天（週一到週五，不管國定假日）是哪一天？',
    ok: (a) => dates.some((d) => dateRe(d).test(a)),
  },
];
const PLAN: { mode: 'CUR' | 'WIDE'; q: string; n: number }[] = [
  ...['B', 'C', 'D'].flatMap((q) => [1, 2].map((n) => ({ mode: 'WIDE' as const, q, n }))),
  { mode: 'WIDE', q: 'A', n: 1 },
  ...['B', 'C', 'D'].map((q) => ({ mode: 'CUR' as const, q, n: 1 })),
];

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const sum = (mode: string) => {
    const r = rows.filter((x) => x.組 === mode);
    return {
      答對: `${r.filter((x) => x.答對).length}/${r.length}`,
      用了計算: r.filter((x) => x.用了計算).length,
      平均秒: Math.round(r.reduce((a, x) => a + Number(x.秒), 0) / (r.length || 1)),
    };
  };
  fs.writeFileSync(
    `${DIR}/out.json`,
    JSON.stringify(
      { 說明字數: { WIDE: G.wide.length }, 摘要: { WIDE: sum('WIDE'), CUR: sum('CUR') }, 每次: rows },
      null,
      2,
    ),
  );
});

it('計算放進全部唯讀的工具：統計以外的事', async () => {
  fs.mkdirSync(DATA, { recursive: true });
  for (const p of PLAN) {
    const q = QS.find((x) => x.id === p.q)!;
    if (q.attach && (!FILE || !fs.existsSync(FILE))) continue;
    G.mode = p.mode;
    G.readDocument = undefined;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike64-'));
    const svc = new MastraService({ dataDir });
    const threadId = `t-${p.mode.toLowerCase()}-${q.id}-${p.n}`;
    const attDir = path.join(dataDir, 'attachments', threadId);
    fs.mkdirSync(attDir, { recursive: true });
    const file = '1-0-sheet.xlsx';
    if (q.attach) fs.copyFileSync(FILE, path.join(attDir, file));
    const events: ChatEvent[] = [];
    const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
      runner: svc.runner,
      resumer: svc.resumer,
      describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
    });
    const t0 = Date.now();
    const r = queue.send({
      text: q.text,
      threadId,
      resourceId: 'p',
      llm: llm(),
      maxSteps: 20,
      nickname: '測試者',
      assistantName: '',
      folders: [invoices, downloads],
      appDataDir: dataDir,
      ...(q.attach
        ? { attachments: [{ path: path.join(attDir, file), name: 'sheet.xlsx', kind: 'office', file }] }
        : {}),
    } as AgentChatSendArgs);
    const mine = () => events.filter((e) => e.runId === r.runId);
    for (let i = 0; i < 24_000 && !mine().some((e) => e.type === 'finish'); i++)
      await new Promise((x) => setTimeout(x, 50));
    if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
    const ev = mine();
    const sec = Math.round((Date.now() - t0) / 1000);
    const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
    const calls = ev.flatMap((e) => (e.type === 'toolCall' ? [{ name: e.toolName, args: e.args }] : []));
    const results = ev.flatMap((e) => (e.type === 'toolResult' ? [e.result] : []));
    const fin = ev.find((e) => e.type === 'finish') as { reason?: string } | undefined;
    fs.writeFileSync(path.join(DATA, `${threadId}.json`), JSON.stringify({ calls, results, answer, finish: fin }, null, 2));
    const names = calls.map((x) => x.name);
    const codes = calls.filter((x) => x.name === 'execute_typescript');
    const codeOk = results.filter(
      (x) => typeof x === 'object' && x !== null && (x as { success?: boolean }).success === true,
    ).length;
    const row = {
      組: p.mode,
      題: q.id,
      n: p.n,
      秒: sec,
      結束: fin?.reason ?? '沒結束',
      答對: q.ok(answer),
      工具: names,
      用了計算: codes.length > 0,
      計算成功次數: codeOk,
    };
    rows.push(row);
    console.log(p.mode, q.id, p.n, `${sec}s`, row.結束, '答對', row.答對, '工具', names.join(','));
  }
}, 7_200_000);
