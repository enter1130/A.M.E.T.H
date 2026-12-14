// 技術驗證 68：計算（Code mode）裡的讀檔
// 起因（技術驗證 65、67）：Workspace 的讀檔工具是給模型分段讀的（加檔名、行號，照 maxOutputTokens 截斷，提示在最後一行）。
//   放在計算裡，程式拿到的不是整份，又不會出錯：試算表的文字檔只讀到前面一段，算成 96.49%（正確 96.77%）。
//   Mastra 沒有「給程式用的完整讀取」工具；完整讀取是程式介面 filesystem.readFile。
// 比較（App 本身的流程：MastraService＋ChatQueue；App 的程式不改，計算的工具在測試裡換）：
//   NOREAD 計算裡拿掉 Workspace 的讀檔（留讀表、讀文件、列出、檔案資訊、搜尋）
//   TEXT   拿掉 Workspace 的讀檔，換成 readText：用 filesystem.readFile 回整份文字
//   （現在的 App 不再跑：A 有技術驗證 65、67 的 5 次，B 有 64、65 的 3 次）
// 題目：
//   A 試算表的結案率（附使用者的試算表；先問「幫我讀取內容，整理說明」再問，96.77%）
//   B 發票資料夾裡 8 張 PDF 發票的總金額
//   E 大的文字檔：訂單資料夾裡 訂單.csv（3,000 列，超過讀檔工具一次回的量）「零件」類別的總金額
// 檔案是使用者的資料：詳細紀錄只寫到 data/（不進版本控制），out.json 只有秒數、工具名稱、答對沒有
// 執行：PowerShell，專案根目錄 $env:FILE='<xlsx 路徑>'; npx vitest run -c spikes/68-code-read/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { makePdf } from '../../packages/shared/src/node/test-pdf.js';

const G = vi.hoisted(() => ({ mode: 'NOREAD' as 'NOREAD' | 'TEXT' }));

vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  const { createCodeMode, createCodeModeInstructions, createTool } = await import('@mastra/core/tools');
  const { QuickJsCodeModeTransport } = await import('@mastra/quickjs');
  const { LocalFilesystem, Workspace, createWorkspaceTools } = await import('@mastra/core/workspace');
  const { stripTypeScriptTypes } = await import('node:module');
  const { z } = await import('zod');
  const os = await import('node:os');
  const KEEP = ['mastra_workspace_list_files', 'mastra_workspace_file_stat', 'mastra_workspace_grep'];
  const pick = (all: Record<string, unknown>) => Object.fromEntries(KEEP.flatMap((k) => (all[k] ? [[k, all[k]]] : [])));
  type Fs = { readFile(p: string, o: { encoding: 'utf-8' }): Promise<unknown> } & Parameters<typeof m.fileLocator>[0];
  const readTable = (fsys?: Fs) =>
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
      execute: async ({ path: p }) => {
        if (!fsys) throw new Error('沒有授權資料夾，也沒有附件');
        return m.readTable(await m.fileLocator(fsys)(p));
      },
    });
  const readText = (fsys?: Fs) =>
    createTool({
      id: 'readText',
      description: '讀文字檔的全部內容（txt、md、csv、json、log 這類）。PDF、Office 檔用 readDocument，試算表用 readTable',
      inputSchema: z.object({ path: z.string() }),
      outputSchema: z.object({ text: z.string() }),
      execute: async ({ path: p }) => {
        if (!fsys) throw new Error('沒有授權資料夾，也沒有附件');
        await m.fileLocator(fsys)(p);
        return { text: String(await fsys.readFile(p, { encoding: 'utf-8' })) };
      },
    });
  // 只用來產生說明的工具定義
  const shapeWs = new Workspace({
    id: 'spike68-shapes',
    mounts: { '/x': new LocalFilesystem({ basePath: os.tmpdir(), readOnly: true, instructions: '' }) },
  });
  const shapeDoc = m.createFileTools({
    fs: shapeWs.filesystem as never,
    signal: new AbortController().signal,
    trash: async () => {},
    track: (_id, p) => p,
  }).readDocument;
  const shapeTools = pick(await createWorkspaceTools(shapeWs as never));
  const text = (mode: string) =>
    createCodeModeInstructions({
      tools: {
        readTable: readTable(),
        readDocument: shapeDoc,
        ...(mode === 'TEXT' ? { readText: readText() } : {}),
        ...shapeTools,
      } as never,
    });
  const INSTR = { NOREAD: text('NOREAD'), TEXT: text('TEXT') };
  return {
    ...m,
    codeModeInstructions: async () => INSTR[G.mode],
    createCodeTools: async (env: Parameters<typeof m.createCodeTools>[0]) => {
      const ws = env.workspace as { filesystem: Fs } | undefined;
      const { tool } = createCodeMode(
        {
          tools: {
            readTable: readTable(ws?.filesystem),
            ...(env.readDocument ? { readDocument: env.readDocument } : {}),
            ...(G.mode === 'TEXT' ? { readText: readText(ws?.filesystem) } : {}),
            ...(ws ? pick(await createWorkspaceTools(ws as never)) : {}),
          } as never,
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
import { codeModeInstructions } from '@projecta/tools';

const DIR = 'spikes/68-code-read';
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

// ---- 測試資料（程式產生的） ----
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike68-files-'));
const invoices = path.join(root, '發票');
const orders = path.join(root, '訂單');
fs.mkdirSync(invoices);
fs.mkdirSync(orders);
const AMOUNTS = [12_800, 4_350, 27_600, 980, 15_420, 8_765, 31_000, 6_210];
AMOUNTS.forEach((a, i) => {
  const no = `INV-2026-${String(i + 1).padStart(3, '0')}`;
  fs.writeFileSync(
    path.join(invoices, `${no}.pdf`),
    makePdf([`INVOICE ${no}`, `Vendor: Supplier ${i + 1}`, `Item: parts x ${i + 2}`, `TOTAL: NT$ ${a.toLocaleString('en-US')}`]),
  );
});
const TOTAL = AMOUNTS.reduce((s, a) => s + a, 0);
const CATS = ['零件', '耗材', '維修', '運費'];
let partsTotal = 0;
const csv = ['訂單編號,日期,類別,金額'];
for (let i = 1; i <= 3000; i++) {
  const cat = CATS[(i * 7) % 4]!;
  const amount = 100 + ((i * 37) % 900) * 10;
  if (cat === '零件') partsTotal += amount;
  csv.push(`SO-${String(i).padStart(5, '0')},2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')},${cat},${amount}`);
}
fs.writeFileSync(path.join(orders, '訂單.csv'), csv.join('\n'));

type Q = { id: string; text: string; ok: (answer: string) => boolean; attach?: boolean };
const num = (a: string) => a.replace(/[,，\s]/g, '');
const QS: Q[] = [
  { id: 'A', text: '幫我算一下 2016 年的結案率是多少？', ok: (a) => /96\.77|96\.8/.test(a), attach: true },
  { id: 'B', text: '發票資料夾裡所有 PDF 發票的總金額是多少？', ok: (a) => num(a).includes(String(TOTAL)) },
  { id: 'E', text: '訂單資料夾裡的 訂單.csv，「零件」類別的總金額是多少？', ok: (a) => num(a).includes(String(partsTotal)) },
];
const ONLY = process.env.ONLY?.split(',');
const PLAN = [
  ...[1, 2, 3].flatMap((n) => (['NOREAD', 'TEXT'] as const).map((mode) => ({ mode, q: 'A', n }))),
  ...[1, 2].flatMap((n) => (['NOREAD', 'TEXT'] as const).map((mode) => ({ mode, q: 'E', n }))),
  ...(['NOREAD', 'TEXT'] as const).map((mode) => ({ mode, q: 'B', n: 1 })),
].filter((p) => !ONLY || ONLY.includes(p.q));

const rows: Record<string, unknown>[] = [];
const save = async () => {
  const len: Record<string, number> = {};
  for (const mode of ['NOREAD', 'TEXT'] as const) {
    G.mode = mode;
    len[mode] = (await codeModeInstructions()).length;
  }
  fs.writeFileSync(`${DIR}/out.json`, `${JSON.stringify({ 說明字數: len, 每次: rows }, null, 2)}\n`);
};

it('計算裡的讀檔：拿掉、換成回整份的', async () => {
  fs.mkdirSync(DATA, { recursive: true });
  if (process.env.CHECK_ONLY) {
    for (const mode of ['NOREAD', 'TEXT'] as const) {
      G.mode = mode;
      const s = await codeModeInstructions();
      console.log('CHECK', mode, s.length, /external_readText/.test(s), /external_mastra_workspace_read_file/.test(s));
      if (/external_readText/.test(s) !== (mode === 'TEXT') || /external_mastra_workspace_read_file/.test(s))
        throw new Error(`說明沒有照 ${mode} 換`);
    }
    return;
  }
  for (const p of PLAN) {
    const q = QS.find((x) => x.id === p.q)!;
    if (q.attach && (!FILE || !fs.existsSync(FILE))) throw new Error('要給 FILE（試算表的路徑）');
    G.mode = p.mode;
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike68-'));
    const svc = new MastraService({ dataDir });
    const threadId = `t-${p.mode}-${q.id}-${p.n}`;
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
        folders: q.attach ? [] : [invoices, orders],
        appDataDir: dataDir,
        ...(attach
          ? { attachments: [{ path: path.join(attDir, file), name: 'sheet.xlsx', kind: 'office', file }] }
          : {}),
      } as AgentChatSendArgs);
      const mine = () => events.filter((e) => e.runId === r.runId);
      for (let i = 0; i < 24_000 && !mine().some((e) => e.type === 'finish'); i++)
        await new Promise((x) => setTimeout(x, 50));
      if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
      return { ev: mine(), sec: Math.round((Date.now() - t0) / 1000) };
    };
    if (q.attach) await ask('幫我讀取內容，整理說明', true);
    const { ev, sec } = await ask(q.text, false);
    const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
    const calls = ev.flatMap((e) => (e.type === 'toolCall' ? [{ name: e.toolName, args: e.args }] : []));
    const results = ev.flatMap((e) => (e.type === 'toolResult' ? [{ result: e.result, isError: e.isError }] : []));
    const fin = ev.find((e) => e.type === 'finish') as { reason?: string } | undefined;
    fs.writeFileSync(
      path.join(DATA, `${threadId}.json`),
      JSON.stringify({ calls, results, answer, finish: fin }, null, 2),
    );
    const code = calls.map((c) => JSON.stringify(c.args));
    const used = (re: RegExp) => code.some((c) => re.test(c));
    const row = {
      組: p.mode,
      題: q.id,
      次: p.n,
      秒: sec,
      結束: fin?.reason ?? '沒結束',
      答對: q.ok(answer),
      工具: calls.map((x) => x.name),
      失敗的步驟: results.filter((r) => r.isError || (r.result as { success?: boolean } | null)?.success === false)
        .length,
      程式裡用了: ['readTable', 'readDocument', 'readText', 'read_file', 'grep', 'list_files', 'require'].filter((k) =>
        used(new RegExp(k === 'require' ? 'require\\(' : `external_\\w*${k}`)),
      ),
    };
    rows.push(row);
    await save();
    console.log('FINAL', JSON.stringify(row));
  }
}, 7_200_000);
