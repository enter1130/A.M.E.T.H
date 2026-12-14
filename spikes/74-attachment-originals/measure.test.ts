// 技術驗證 74：/附件 只放原始檔（不產生讀出來的文字版 .txt）時，長文件、試算表的問題答得好嗎
// 比較：現在（原始檔＋文字版，說明指向文字版）vs 只放原始檔（$env:SPIKE74='原始檔'，要先套 改法.diff）
// 題目（附件和問題放在同一則訊息，每題一段新對話；App 的流程 MastraService＋ChatQueue、步數上限 20）：
//   長合約 Word、PDF 各三題：第 87 條、第 9 章重點、「違約金」在哪幾條
//   維修紀錄.xlsx（3,000 列＋9 列空白）：總筆數
// 執行（專案根目錄，先跑 check.test.ts 和 make-pdf.cjs 產生資料）：
//   LABEL=現在 npx vitest run -c spikes/74-attachment-originals/vitest.config.ts spikes/74-attachment-originals/measure.test.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';

import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { CH9_TOPICS, makeContract, PENALTY_ARTICLES } from './fixtures.js';

const DIR = 'spikes/74-attachment-originals';
const DATA = path.join(DIR, 'data');
const LABEL = String(process.env.LABEL ?? '現在');
const ONLY = (process.env.ONLY ?? 'W1,W2,W3,P1,P2,P3,X').split(',');
const TIMES = Number(process.env.TIMES ?? 2);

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

// 試算表：3,000 列＋中間 9 列空白（同技術驗證 73 的形狀，內容簡化）
async function maintenanceXlsx(): Promise<string> {
  const f = path.join(DATA, '維修紀錄.xlsx');
  if (fs.existsSync(f)) return f;
  const lines = ['| 作業日 | 裝置 | 作業原因 | 作業者 |', '| --- | --- | --- | --- |'];
  const blanks = new Set([343, 359, 402, 611, 698, 699, 700, 898, 1091]);
  for (let i = 0; i < 3000; i++) {
    if (blanks.has(i)) lines.push('|  |  |  |  |');
    lines.push(`| 2026-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')} | A0${(i % 5) + 1} | ${['定期保養', '警報停止', '微粒異常'][i % 3]} | ${['王小明', '陳大文', '林美華', '客戶'][i % 4]} |`);
  }
  const md = path.join(DATA, '維修紀錄.md');
  fs.writeFileSync(md, lines.join('\n') + '\n');
  const { convert } = await import('officeparser');
  fs.writeFileSync(f, Buffer.from((await convert(md, 'xlsx')).value as unknown as Uint8Array));
  return f;
}

const num = (a: string) => a.replace(/[,，\s]/g, '');
type Q = { id: string; file: () => Promise<string>; text: string; ok: (a: string) => boolean; note?: (a: string) => Record<string, unknown> };
const contract = () => makeContract(DATA);
const docQs = (id: string, pick: (c: { docx: string; pdf: string }) => string): Q[] => [
  {
    id: `${id}1`,
    file: async () => pick(await contract()),
    text: '這份契約的第 87 條寫什麼？',
    ok: (a) => /稽核報告/.test(a) && /七年|7 ?年/.test(a),
  },
  {
    id: `${id}2`,
    file: async () => pick(await contract()),
    text: '幫我整理第九章的重點',
    ok: (a) => CH9_TOPICS.filter((t) => a.includes(t)).length >= 6,
    note: (a) => ({ 提到的主題: CH9_TOPICS.filter((t) => a.includes(t)).length }),
  },
  {
    id: `${id}3`,
    file: async () => pick(await contract()),
    text: '這份契約裡哪幾條有提到違約金？',
    ok: (a) => PENALTY_ARTICLES.every((n) => new RegExp(`第 ?${n} ?條`).test(a)),
    note: (a) => ({ 找到的: PENALTY_ARTICLES.filter((n) => new RegExp(`第 ?${n} ?條`).test(a)) }),
  },
];
const QS: Q[] = [
  ...docQs('W', (c) => c.docx),
  ...docQs('P', (c) => c.pdf),
  { id: 'X', file: maintenanceXlsx, text: '這份表總共有幾筆資料？', ok: (a) => num(a).includes('3000'), note: (a) => ({ 提到空白列: /空白|空的列|略過/.test(a) }) },
];

const out = `${DIR}/out-${LABEL}.json`;
const rows: Record<string, unknown>[] = [];

it(`附件只放原始檔（${LABEL}）`, async () => {
  fs.mkdirSync(DATA, { recursive: true });
  for (const q of QS.filter((x) => ONLY.includes(x.id)))
    for (let n = 1; n <= TIMES; n++) {
      const src = await q.file();
      const name = path.basename(src);
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike74-'));
      const svc = new MastraService({ dataDir });
      const threadId = `t-${q.id}-${n}`;
      const attDir = path.join(dataDir, 'attachments', threadId);
      fs.mkdirSync(attDir, { recursive: true });
      const file = `1-0-${name}`;
      fs.copyFileSync(src, path.join(attDir, file));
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
        folders: [],
        appDataDir: dataDir,
        attachments: [{ path: path.join(attDir, file), name, kind: name.endsWith('.pdf') ? 'pdf' : 'office', file }],
      } as AgentChatSendArgs);
      const mine = () => events.filter((e) => e.runId === r.runId);
      for (let i = 0; i < 12_000 && !mine().some((e) => e.type === 'finish'); i++) await new Promise((x) => setTimeout(x, 50));
      if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
      const ev = mine();
      const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
      const calls = ev.flatMap((e) => (e.type === 'toolCall' ? [{ name: e.toolName, args: e.args }] : []));
      const results = ev.flatMap((e) =>
        e.type === 'toolResult' ? [{ result: e.result, isError: e.isError, len: (e as { truncated?: { originalLength: number } }).truncated?.originalLength }] : [],
      );
      const fin = ev.find((e) => e.type === 'finish') as { reason?: string } | undefined;
      const placed = fs.readdirSync(path.join(attDir, 'fulltext')).sort();
      fs.writeFileSync(path.join(DATA, `${LABEL}-${threadId}.json`), JSON.stringify({ ask: q.text, placed, calls, results, answer, finish: fin }, null, 2));
      const code = calls.filter((c) => c.name === 'execute_typescript').map((c) => String((c.args as { code?: string })?.code ?? ''));
      const row = {
        題: q.id,
        次: n,
        秒: Math.round((Date.now() - t0) / 1000),
        結束: fin?.reason ?? '沒結束',
        答對: q.ok(answer),
        步數: calls.length,
        失敗的步驟: results.filter((x) => x.isError || (x.result as { success?: boolean } | null)?.success === false).length,
        最大的結果字數: Math.max(0, ...results.map((x) => x.len ?? JSON.stringify(x.result ?? '').length)),
        用的工具: calls.map((c) => c.name.replace('mastra_workspace_', '')),
        程式裡用了: ['readTable', 'readDocument', 'readText', 'grep', 'list_files'].filter((t) => code.some((c) => new RegExp(`external_\\w*${t}`).test(c))),
        讀文字版: calls.some((c) => /\.(pdf|docx|xlsx)\.txt/.test(JSON.stringify(c.args ?? ''))),
        附件資料夾: placed,
        ...(q.note ? q.note(answer) : {}),
      };
      rows.push(row);
      fs.writeFileSync(out, `${JSON.stringify({ 改法: LABEL, 每次: rows }, null, 2)}\n`);
      console.log('FINAL', JSON.stringify(row));
    }
}, 7_200_000);
