// 技術驗證 84：讀表的結果說略過了幾列空白列（不改 App 的檔案：測試裡用 vi.mock 換掉 @projecta/tools 的計算工具和說明）
//   空白列在 officeparser 的結果裡沒有列，但每一格帶著 Excel 的列號（metadata.row）：標題列到最後一列資料之間缺的列號就是空白列。
//   每個工作表多 blankRows（略過幾列空白列），讀表的說明寫它是什麼。
//   現況（LABEL=現況）用技術驗證 82 的紀錄：「總筆數」6 次都沒提到空白列。
// 執行：PowerShell，專案根目錄 $env:LABEL='空白列'; $env:ONLY='M'; $env:TIMES='3'; npx.cmd vitest run -c spikes/84-blank-rows/vitest.config.ts
//   CHECK=1：不呼叫模型，只看 blankRows 算得對不對（寫到 data/check.txt）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it, vi } from 'vitest';

vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  const { createCodeMode, createCodeModeInstructions, createTool } = await import('@mastra/core/tools');
  const { QuickJsCodeModeTransport } = await import('@mastra/quickjs');
  const { newQuickJSWASMModuleFromVariant, newVariant, RELEASE_SYNC } = await import('quickjs-emscripten');
  const { stripTypeScriptTypes } = await import('node:module');
  const { z } = await import('zod');
  const { attachmentKind } = await import('@projecta/shared');
  type Node = { type: string; text?: string; metadata?: { sheetName?: string; row?: number }; children?: Node[] };
  /** 每個工作表：標題列到最後一列資料之間，缺了幾個 Excel 列號 */
  const blankRowsOf = async (file: string) => {
    const { parseOffice } = await import('officeparser');
    const ast = await parseOffice(file, { extractAttachments: false, ocr: false });
    return (ast.content as Node[])
      .filter((s) => s.type === 'sheet')
      .map((s) => {
        const nums = (s.children ?? [])
          .filter((r) => r.type === 'row' && (r.children ?? []).some((c) => String(c.text ?? '').trim()))
          .map((r) => r.children?.[0]?.metadata?.row ?? -1);
        return nums.length < 2 ? 0 : nums[nums.length - 1]! - nums[0]! + 1 - nums.length;
      });
  };
  const readTable = async (file: string) => {
    const t = await m.readTable(file);
    const blanks = await blankRowsOf(file);
    return { sheets: t.sheets.map((s, i) => ({ ...s, blankRows: blanks[i] ?? 0 })) };
  };
  const tableSpec = {
    id: 'readTable' as const,
    description:
      '讀 Excel 試算表（xlsx）。每個工作表：columns 是每一欄的名稱、幾列有值（filled）、幾種不同的值（distinct）；' +
      'rows 是每一列（欄位名稱 → 值，值都是文字，空的不列）；blankRows 是略過的空白列數（標題列到最後一列資料之間，不在 rows 裡）。第一個有內容的列當欄位名稱',
    inputSchema: z.object({ path: z.string() }),
    outputSchema: z.object({
      sheets: z.array(
        z.object({
          name: z.string(),
          columns: z.array(z.object({ name: z.string(), filled: z.number(), distinct: z.number() })),
          rows: z.array(z.record(z.string(), z.string())),
          blankRows: z.number(),
        }),
      ),
    }),
  };
  const textSpec = {
    id: 'readText' as const,
    description: '讀文字檔的全部內容（txt、md、csv、json、log 這類）。PDF、Office 檔用 readDocument，試算表用 readTable',
    inputSchema: z.object({ path: z.string() }),
    outputSchema: z.object({ text: z.string() }),
  };
  // App 的例子（技術驗證 83）照樣接在最後：從 App 的說明裡拿，不另外寫一份
  const example = m.codeModeInstructions().slice(m.codeModeInstructions().indexOf('\n\n例子（'));
  const unavailable = <T extends { id: string; description: string; inputSchema: unknown }>(spec: T) =>
    createTool({ ...(spec as never), execute: async () => { throw new Error('沒有授權資料夾，也沒有附件'); } });
  const PAGES = (256 * 1024 * 1024) / 65536;
  const transport = {
    requiresSandbox: false,
    run: async (opts: never) => {
      const wasmMemory = new WebAssembly.Memory({ initial: PAGES, maximum: PAGES });
      const module = await newQuickJSWASMModuleFromVariant(newVariant(RELEASE_SYNC, { wasmMemory }));
      return new QuickJsCodeModeTransport({ module, memoryLimitMb: 128, stripTypes: (code: string) => stripTypeScriptTypes(code) }).run(opts);
    },
  };
  return {
    ...m,
    __readTable: readTable,
    codeModeInstructions: () =>
      createCodeModeInstructions({
        tools: { readTable: unavailable(tableSpec), readDocument: unavailable(m.readDocumentSpec), readText: unavailable(textSpec) },
      }) + example,
    createCodeTools: (env: { workspace?: object; readDocument?: unknown }) => {
      const ws = env.workspace as { filesystem: import('@projecta/tools').TreeFilesystem } | undefined;
      const doc = (env.readDocument as never) ?? unavailable(m.readDocumentSpec);
      const table = ws
        ? createTool({ ...(tableSpec as never), execute: async ({ path: p }: { path: string }) => readTable(await m.fileLocator(ws.filesystem)(p)) })
        : unavailable(tableSpec);
      const text = ws
        ? createTool({
            ...(textSpec as never),
            execute: async ({ path: p }: { path: string }) => {
              await m.fileLocator(ws.filesystem)(p);
              if (await ws.filesystem.isDirectory(p)) throw new Error(`這是資料夾，不是檔案：${p}`);
              if (attachmentKind(p) !== 'text') throw new Error(`不是文字檔：${p}（PDF、Office 檔用 readDocument，試算表用 readTable）`);
              return { text: m.stripBom(String(await ws.filesystem.readFile(p, { encoding: 'utf-8' }))) };
            },
          })
        : unavailable(textSpec);
      const { tool } = createCodeMode({ tools: { readTable: table, readDocument: doc, readText: text }, timeout: 60_000 }, transport as never);
      return { [tool.id]: tool };
    },
  };
});

import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { makePdf } from '@projecta/shared/node';

import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/84-blank-rows';
const DATA = path.join(DIR, 'data');
const LABEL = String(process.env.LABEL ?? '空白列');
const ONLY = (process.env.ONLY ?? 'R,M,F,K,P').split(',');
const TIMES = Number(process.env.TIMES ?? 3);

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

// ---- 假資料 ----
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike84-files-'));
const folder = path.join(root, '文件');
fs.mkdirSync(folder);
/** 固定的亂數（每次跑資料都一樣） */
let seed = 20261214;
const rnd = (n: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed % n;
};
const pick = <T>(a: readonly T[]) => a[rnd(a.length)]!;

async function xlsx(md: string, name: string): Promise<string> {
  const src = path.join(root, `${name}.md`);
  fs.writeFileSync(src, md);
  const { convert } = await import('officeparser');
  const f = path.join(folder, name);
  fs.writeFileSync(f, Buffer.from((await convert(src, 'xlsx')).value as unknown as Uint8Array));
  return f;
}

const WORKERS = ['客戶', '王小明', '陳大文', '林美華', '張志強', '李怡君', '未登錄'];

// R：申請單，一張單一列，後面附每月統計（每一列都重複帶當月的申請數、結案數），2010～2025 年約 2 萬列
const R = { total2016: 0, closed2016: 0 };
function requestMd(): string {
  const rows: { no: string; ym: string; closed: string }[] = [];
  for (let year = 2010; year <= 2025; year++)
    for (let m = 1; m <= 12; m++) {
      const n = 80 + rnd(40);
      for (let k = 0; k < n; k++)
        rows.push({
          no: `M${year}${String(m).padStart(2, '0')}${String(k + 1).padStart(3, '0')}`,
          ym: `${year}${String(m).padStart(2, '0')}`,
          closed: rnd(10) < 8 ? '1' : '0',
        });
    }
  const stat = new Map<string, { n: number; c: number }>();
  for (const r of rows) {
    const s = stat.get(r.ym) ?? { n: 0, c: 0 };
    s.n++;
    if (r.closed === '1') s.c++;
    stat.set(r.ym, s);
  }
  R.total2016 = rows.filter((r) => r.ym.startsWith('2016')).length;
  R.closed2016 = rows.filter((r) => r.ym.startsWith('2016') && r.closed === '1').length;
  const lines = ['| 單號 | 年月 | 申請人 | 結案否 | 統計年月 | 申請數 | 結案數 |', '| --- | --- | --- | --- | --- | --- | --- |'];
  for (const r of rows) {
    const s = stat.get(r.ym)!;
    lines.push(`| ${r.no} | ${r.ym} | ${pick(WORKERS.slice(1, 6))} | ${r.closed} | ${r.ym} | ${s.n} | ${s.c} |`);
  }
  return lines.join('\n') + '\n';
}

// M：維修紀錄，3,000 列＋中間 9 列空白（同技術驗證 73）
const DEVICES = ['A01', 'A02', 'A03', 'A04', 'B01', 'B02', 'B04', 'C01', 'C02', 'D01'];
const REASONS = ['定期保養', '裝置警報停止', '微粒異常', '其他停止', '調查調整'];
const PLACES = ['遮罩', '靶材', '腔體清潔', '閥門', '升降機構', '傳送模組', '其他'];
const KINDS = ['定期保養', '零件更換', '調整', '調查', '動作確認'];
const M = { total: 0, a03: 0 };
function maintenanceMd(): string {
  const lines = ['| 作業日 | 裝置 | 模組 | 作業原因 | 作業位置 | 作業種類 | 作業者 | 作業內容 |', '| --- | --- | --- | --- | --- | --- | --- | --- |'];
  const blanks = new Set([343, 359, 402, 611, 698, 699, 700, 898, 1091]);
  for (let i = 0; i < 3000; i++) {
    if (blanks.has(i)) lines.push('|  |  |  |  |  |  |  |  |');
    const dev = pick(DEVICES);
    const worker = WORKERS[Math.min(rnd(12), WORKERS.length - 1)]!;
    const day = `2026-${String(rnd(12) + 1).padStart(2, '0')}-${String(rnd(28) + 1).padStart(2, '0')}`;
    const text = `警報代碼 E${1000 + rnd(900)}；確認裝置和晶圓狀態無異常；${pick(PLACES)}拆下檢查後重新安裝並調整位置，測試運轉 ${rnd(20) + 5} 片後交還客戶，後續持續觀察數據`;
    lines.push(`| ${day} | ${dev} | F${rnd(4) + 1} | ${pick(REASONS)} | ${pick(PLACES)} | ${pick(KINDS)} | ${worker} | ${text} |`);
    M.total++;
    if (dev === 'A03') M.a03++;
  }
  return lines.join('\n') + '\n';
}

// F：報表資料夾，24 個月的 CSV 放在三層深的子資料夾（同技術驗證 73）
const CATS = ['零件', '耗材', '維修', '運費'];
const reports = path.join(root, '報表');
let reportSum = 0;
for (const year of [2024, 2025])
  for (let m = 1; m <= 12; m++) {
    const dir = path.join(reports, String(year), m <= 6 ? '上半年' : '下半年');
    fs.mkdirSync(dir, { recursive: true });
    const lines = ['日期,項目,金額'];
    for (let d = 1; d <= 20; d++) {
      const amount = 1000 + rnd(9000);
      reportSum += amount;
      lines.push(`${year}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')},${pick(CATS)},${amount}`);
    }
    fs.writeFileSync(path.join(dir, `${year}-${String(m).padStart(2, '0')}.csv`), lines.join('\n'));
  }

// K：紀錄資料夾，30 個 log，「逾時」出現的次數（同一行可能兩次）和最多的那個檔（同技術驗證 73）
const logs = path.join(root, '紀錄');
fs.mkdirSync(logs);
let timeoutCount = 0;
for (let i = 1; i <= 30; i++) {
  const lines: string[] = [];
  for (let k = 0; k < 400; k++) {
    const r = rnd(i === 17 ? 6 : 40);
    const day = `2026-11-${String((k % 28) + 1).padStart(2, '0')}`;
    if (r === 0) {
      lines.push(`${day} 警告 連線逾時，重試後再次逾時`);
      timeoutCount += 2;
    } else if (r === 1) {
      lines.push(`${day} 警告 回應逾時`);
      timeoutCount += 1;
    } else lines.push(`${day} 資訊 第 ${k} 批完成，耗時 ${rnd(90) + 10} 秒`);
  }
  fs.writeFileSync(path.join(logs, `機台-${String(i).padStart(2, '0')}.log`), lines.join('\n'));
}

// P：發票資料夾，8 個 PDF，每個最後一頁有 TOTAL（程式裡要用讀文件）
const invoices = path.join(root, '發票');
fs.mkdirSync(invoices);
let invoiceSum = 0;
for (let i = 1; i <= 8; i++) {
  const amount = 1000 + rnd(90000);
  invoiceSum += amount;
  const no = `INV-2026-${String(i).padStart(3, '0')}`;
  fs.writeFileSync(
    path.join(invoices, `${no}.pdf`),
    makePdf([`INVOICE ${no}`, `Vendor: Supplier ${i}`, `Item: parts x ${i + 2}`, `TOTAL: NT$ ${amount.toLocaleString('en-US')}`]),
  );
}

const num = (a: string) => a.replace(/[,，\s]/g, '');
type Ask = { text: string; attach?: boolean; ok?: (answer: string) => boolean; note?: (answer: string) => Record<string, unknown> };
type Q = { id: string; file?: () => Promise<string>; name?: string; folders: string[]; asks: Ask[] };
let mFile: Promise<string> | undefined;
let rFile: Promise<string> | undefined;
const rate = () => ((R.closed2016 / R.total2016) * 100).toFixed(1);
const QS: Q[] = [
  {
    id: 'R',
    file: () => (rFile ??= xlsx(requestMd(), '申請單.xlsx')),
    name: '申請單.xlsx',
    folders: [],
    asks: [
      { text: '幫我讀取內容，整理說明', attach: true },
      {
        text: '幫我算一下 2016 年的結案率是多少？',
        ok: (a) => a.includes(rate()),
        note: () => ({ 正確: `${R.closed2016}/${R.total2016}=${rate()}%` }),
      },
    ],
  },
  {
    id: 'M',
    file: () => (mFile ??= xlsx(maintenanceMd(), '維修紀錄.xlsx')),
    name: '維修紀錄.xlsx',
    folders: [folder],
    asks: [
      { text: '閱讀內容', attach: true },
      { text: '查看 A03 的相關統計', ok: (a) => num(a).includes(String(M.a03)) },
      {
        text: '可以幫我算總筆數嗎？全部的，不是 A03',
        ok: (a) => num(a).includes(String(M.total)),
        note: (a) => ({ 提到空白列: /空白|空的列|略過/.test(a), 提到9列: /9\s*(列|筆)/.test(a) }),
      },
    ],
  },
  {
    id: 'F',
    folders: [reports],
    asks: [{ text: '報表資料夾裡所有月份的 csv，金額全部加起來是多少？', ok: (a) => num(a).includes(String(reportSum)) }],
  },
  {
    id: 'K',
    folders: [logs],
    asks: [
      {
        text: '紀錄資料夾裡的 log 檔，「逾時」總共出現幾次？哪一個檔案最多？',
        ok: (a) => num(a).includes(String(timeoutCount)) && a.includes('機台-17'),
      },
    ],
  },
  {
    id: 'P',
    folders: [invoices],
    asks: [{ text: '發票資料夾裡所有 PDF 發票的總金額加起來是多少？', ok: (a) => num(a).includes(String(invoiceSum)) }],
  },
];

const out = `${DIR}/out-${LABEL}.json`;
const rows: Record<string, unknown>[] = [];

it(`讀表說略過幾列空白列（${LABEL}）`, async () => {
  if (process.env.CHECK) {
    const t = (await import('@projecta/tools')) as unknown as { __readTable: (f: string) => Promise<{ sheets: { rows: unknown[]; blankRows: number }[] }> };
    fs.mkdirSync(DATA, { recursive: true });
    const r = await t.__readTable(await QS[1]!.file!());
    fs.writeFileSync(path.join(DATA, 'check.txt'), `維修紀錄：rows ${r.sheets[0]!.rows.length}、blankRows ${r.sheets[0]!.blankRows}（應該是 ${M.total}、9）\n`);
    return;
  }
  fs.mkdirSync(DATA, { recursive: true });
  for (const q of QS.filter((x) => ONLY.includes(x.id)))
    for (let n = 1; n <= TIMES; n++) {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike84-'));
      const svc = new MastraService({ dataDir });
      const threadId = `thread-${crypto.randomUUID()}`;
      const attDir = path.join(dataDir, 'attachments', threadId);
      fs.mkdirSync(attDir, { recursive: true });
      const file = q.name ? `1-0-${q.name}` : '';
      if (q.file) fs.copyFileSync(await q.file(), path.join(attDir, file));
      const events: ChatEvent[] = [];
      const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
        runner: svc.runner,
        resumer: svc.resumer,
        describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
      });
      for (const [k, ask] of q.asks.entries()) {
        const t0 = Date.now();
        const r = queue.send({
          text: ask.text,
          threadId,
          resourceId: 'p',
          llm: llm(),
          maxSteps: 20,
          nickname: '測試者',
          assistantName: '',
          folders: q.folders,
          appDataDir: dataDir,
          ...(ask.attach ? { attachments: [{ path: path.join(attDir, file), name: q.name, kind: 'office', file }] } : {}),
        } as AgentChatSendArgs);
        const mine = () => events.filter((e) => e.runId === r.runId);
        for (let i = 0; i < 12_000 && !mine().some((e) => e.type === 'finish'); i++)
          await new Promise((x) => setTimeout(x, 50));
        if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
        const ev = mine();
        const sec = Math.round((Date.now() - t0) / 1000);
        const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
        const calls = ev.flatMap((e) => (e.type === 'toolCall' ? [{ id: e.toolCallId, name: e.toolName, args: e.args }] : []));
        const nameOf = (id: string) => calls.find((c) => c.id === id)?.name ?? '';
        const results = ev.flatMap((e) =>
          e.type === 'toolResult' ? [{ name: nameOf(e.toolCallId), result: e.result, isError: e.isError }] : [],
        );
        const fin = ev.find((e) => e.type === 'finish') as { reason?: string } | undefined;
        fs.writeFileSync(
          path.join(DATA, `${LABEL}-${q.id}-${n}-${k}.json`),
          JSON.stringify({ ask: ask.text, calls, results, answer, finish: fin }, null, 2),
        );
        if (!ask.ok) continue;
        const code = calls.filter((c) => c.name === 'execute_typescript').map((c) => String((c.args as { code?: string })?.code ?? ''));
        const used = (re: RegExp) => code.some((c) => re.test(c));
        const codeSizes = results.filter((x) => x.name === 'execute_typescript').map((x) => JSON.stringify(x.result ?? '').length);
        const row = {
          題: `${q.id}${k}`,
          次: n,
          秒: sec,
          結束: fin?.reason ?? '沒結束',
          答對: ask.ok(answer),
          步數: calls.length,
          失敗的步驟: results.filter((x) => x.isError || (x.result as { success?: boolean } | null)?.success === false).length,
          計算最大回傳字數: Math.max(0, ...codeSizes),
          程式裡用了: ['readTable', 'readDocument', 'readText'].filter((t) => used(new RegExp(`external_${t}`))),
          外面叫的工具: calls.filter((c) => c.name !== 'execute_typescript').map((c) => c.name.replace('mastra_workspace_', '')),
          寫了require: used(/require\(/),
          在外面叫external: calls.some((c) => c.name.startsWith('external_')),
          程式用到每月統計欄: used(/申請數|結案數/),
          ...(ask.note ? ask.note(answer) : {}),
        };
        rows.push(row);
        fs.writeFileSync(out, `${JSON.stringify({ 改法: LABEL, 每次: rows }, null, 2)}\n`);
        console.log('FINAL', JSON.stringify(row));
      }
    }
}, 14_400_000);
