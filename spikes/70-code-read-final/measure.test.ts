// 技術驗證 70：計算裡的讀檔換成 readText（回整份文字）、工具結果上限 1 MB 之後，用 App 本身的程式（沒有 mock）、真的模型跑一次
// 題目（照 App 的流程：MastraService＋ChatQueue、步數上限 20）：
//   A 試算表的結案率（附使用者的試算表；先問「幫我讀取內容，整理說明」再問，96.77%）
//   B 發票資料夾裡 8 張 PDF 發票的總金額
//   E 大的文字檔：訂單資料夾裡 訂單.csv（3,000 列、約 96 KB）「零件」類別的總金額
//   F 超過上限的文字檔：訂單資料夾裡 歷年訂單.csv（45,000 列、約 1.4 MB）「零件」類別的總金額：看模型收到「結果太大」之後怎麼做
// 檔案是使用者的資料：詳細紀錄只寫到 data/（不進版本控制），out.json 只有秒數、工具名稱、答對沒有
// 執行：PowerShell，專案根目錄 $env:FILE='<xlsx 路徑>'; npx vitest run -c spikes/70-code-read-final/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { makePdf } from '../../packages/shared/src/node/test-pdf.js';

import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { codeModeInstructions } from '@projecta/tools';

const DIR = 'spikes/70-code-read-final';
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
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike70-files-'));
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
let bigPartsTotal = 0;
const bigCsv = ['訂單編號,日期,類別,金額'];
for (let i = 1; i <= 45000; i++) {
  const cat = CATS[(i * 7) % 4]!;
  const amount = 100 + ((i * 37) % 900) * 10;
  if (cat === '零件') bigPartsTotal += amount;
  bigCsv.push(`SO-${String(i).padStart(5, '0')},2025-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')},${cat},${amount}`);
}
fs.writeFileSync(path.join(orders, '歷年訂單.csv'), bigCsv.join('\n'));

type Q = { id: string; text: string; ok: (answer: string) => boolean; attach?: boolean };
const num = (a: string) => a.replace(/[,，\s]/g, '');
const QS: Q[] = [
  { id: 'A', text: '幫我算一下 2016 年的結案率是多少？', ok: (a) => /96\.77|96\.8/.test(a), attach: true },
  { id: 'B', text: '發票資料夾裡所有 PDF 發票的總金額是多少？', ok: (a) => num(a).includes(String(TOTAL)) },
  { id: 'E', text: '訂單資料夾裡的 訂單.csv，「零件」類別的總金額是多少？', ok: (a) => num(a).includes(String(partsTotal)) },
  {
    id: 'F',
    text: '訂單資料夾裡的 歷年訂單.csv，「零件」類別的總金額是多少？',
    ok: (a) => num(a).includes(String(bigPartsTotal)),
  },
];
const ONLY = process.env.ONLY?.split(',');
const PLAN = [
  { q: 'E', n: 1 },
  { q: 'E', n: 2 },
  { q: 'F', n: 1 },
  { q: 'B', n: 1 },
  { q: 'A', n: 1 },
  { q: 'A', n: 2 },
].filter((p) => !ONLY || ONLY.includes(p.q));

const rows: Record<string, unknown>[] = [];
const save = async () =>
  fs.writeFileSync(
    `${DIR}/out.json`,
    `${JSON.stringify({ 說明字數: (await codeModeInstructions()).length, 每次: rows }, null, 2)}\n`,
  );

it('改好的 App：計算裡讀文字檔回整份、工具結果上限 1 MB', async () => {
  fs.mkdirSync(DATA, { recursive: true });
  for (const p of PLAN) {
    const q = QS.find((x) => x.id === p.q)!;
    if (q.attach && (!FILE || !fs.existsSync(FILE))) throw new Error('要給 FILE（試算表的路徑）');
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike70-'));
    const svc = new MastraService({ dataDir });
    const threadId = `t-${q.id}-${p.n}`;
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
