// 技術驗證 111：讀文件（readDocument）加上 outputSchema 後，計算答得好不好（全面檢查 18 的後續）
// 起因：補上 outputSchema 後，Mastra 會把回傳的型別寫進計算的說明（模型看得到）。
//   A 現在：declare function external_readDocument(...): Promise<unknown>
//   B 加上：Promise<{ path: string; pages: number; next?: string; content: string; images?: string[] }>
//   （instructions.test.ts 產生兩版，out-instructions.txt）
// 只換說明裡那一行（vi.mock 換 @projecta/tools 的 codeModeInstructions），其他照 App：MastraService＋ChatQueue、授權一個資料夾、步數上限 20
// 題目（程式產生的假資料）：
//   延期：6 份 Word 會議紀錄，「延期」各 3、0、5、2、1、4 次，共 15 次
//   頁數：5 份 PDF，各 3、7、2、5、4 頁，共 21 頁
// 每題每版 3 次（LLM 伺服器是共用的，流量要小）；記：答對、失敗的步驟、步數、時間、程式
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/111-read-document-output/vitest.config.ts spikes/111-read-document-output/measure.test.ts
//       VARIANT=A 或 B；RUNS=3
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { makeOffice, makePdf } from '@projecta/shared/testing';

const { VARIANT, TYPED } = vi.hoisted(() => ({
  VARIANT: process.env.VARIANT ?? 'A',
  TYPED: 'Promise<{ path: string; pages: number; next?: string; content: string; images?: string[] }>',
}));
vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  if (VARIANT !== 'B') return m;
  return {
    ...m,
    codeModeInstructions: () => {
      const s = m.codeModeInstructions();
      const from = 'offset?: number }): Promise<unknown>;';
      if (!s.includes(from)) throw new Error('說明裡找不到讀文件那一行');
      return s.replace(from, `offset?: number }): ${TYPED};`);
    },
  };
});
import { codeModeInstructions } from '@projecta/tools';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/111-read-document-output';
const RUNS = Number(process.env.RUNS ?? 3);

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
  vision: false,
  reasoning: true,
});

const DELAYS = [3, 0, 5, 2, 1, 4];
const PAGES = [3, 7, 2, 5, 4];
const CASES = [
  { key: '延期', q: '「/private/會議紀錄」資料夾裡的每一份會議紀錄，各提到幾次「延期」？總共幾次？', total: 15 },
  { key: '頁數', q: '「/private/報告」資料夾裡的 PDF 各有幾頁？總共幾頁？', total: 21 },
];

async function makeData(root: string) {
  const folder = path.join(root, 'private');
  const notes = path.join(folder, '會議紀錄');
  const reports = path.join(folder, '報告');
  fs.mkdirSync(notes, { recursive: true });
  fs.mkdirSync(reports, { recursive: true });
  const topics = ['網站改版', '倉庫盤點', '新人訓練', '年度預算', '客服流程', '設備採購'];
  for (const [i, n] of DELAYS.entries()) {
    const lines = [`# 第 ${i + 1} 次週會：${topics[i]}`, '', `出席：王小明、李大華、陳美玲`, ''];
    for (let k = 0; k < 6; k++) {
      lines.push(`## 事項 ${k + 1}`, '');
      lines.push(k < n ? `${topics[i]}的第 ${k + 1} 項工作延期到下個月，負責人重新排時程。` : `${topics[i]}的第 ${k + 1} 項工作照原訂時程進行。`, '');
    }
    fs.writeFileSync(path.join(notes, `週會${String(i + 1).padStart(2, '0')}.docx`), await makeOffice(lines.join('\n'), 'docx'));
  }
  const names = ['Q1 sales', 'Q2 sales', 'audit', 'hiring plan', 'budget'];
  for (const [i, n] of PAGES.entries())
    fs.writeFileSync(
      path.join(reports, `${names[i]}.pdf`),
      makePdf(Array.from({ length: n }, (_, p) => `${names[i]} report page ${p + 1}`)),
    );
  return folder;
}

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const sum = Object.fromEntries(
    CASES.map((c) => {
      const r = rows.filter((x) => x.題 === c.key);
      const total = (k: string) => r.reduce((a, x) => a + (x[k] as number), 0);
      return [
        c.key,
        {
          答對: `${r.filter((x) => x.答對).length}/${r.length}`,
          用了計算: `${r.filter((x) => (x.計算次數 as number) > 0).length}/${r.length}`,
          失敗的步驟: total('失敗的步驟'),
          步數: total('步數'),
          秒: total('秒'),
        },
      ];
    }),
  );
  fs.writeFileSync(
    `${DIR}/out-${VARIANT}.json`,
    JSON.stringify({ 說明裡讀文件那一行: codeModeInstructions().split('\n').find((l) => l.includes('external_readDocument')), 摘要: sum, 每次: rows }, null, 2),
  );
});

it(`計算（${VARIANT}）`, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike111-'));
  const folder = await makeData(root);
  const svc = new MastraService({ dataDir: root });
  svc.bridge = { request: async () => ({}) } as never;
  for (let n = 1; n <= RUNS; n++)
    for (const c of CASES.filter((x) => !process.env.ONLY || x.key === process.env.ONLY)) {
      const events: ChatEvent[] = [];
      const queue = new ChatQueue<AgentChatSendArgs>((e) => {
        events.push(e);
        // DEBUG=1：每個事件印出來（找卡住的地方）
        if (process.env.DEBUG && e.type !== 'text' && e.type !== 'reasoning')
          console.log(new Date().toISOString().slice(11, 19), e.type, JSON.stringify(e).slice(0, 160));
      }, {
        runner: svc.runner,
        resumer: svc.resumer,
        describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
      });
      const t0 = Date.now();
      const r = queue.send({
        text: c.q,
        resourceId: `p${VARIANT}${CASES.indexOf(c)}n${n}`,
        llm: llm(),
        maxSteps: 20,
        nickname: '測試者',
        assistantName: '',
        folders: [folder],
        ownFolder: path.join(root, 'own'),
        appDataDir: root,
        mcpServers: [],
      } as unknown as AgentChatSendArgs);
      const mine = () => events.filter((e) => e.runId === r.runId);
      for (let i = 0; i < 12_000 && !mine().some((e) => e.type === 'finish'); i++) {
        // 這幾題不用確認；萬一跳卡就拒絕
        for (const e of mine()) if (e.type === 'approvalRequired') queue.respond(r.runId, { decision: 'deny' });
        await new Promise((x) => setTimeout(x, 50));
      }
      if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
      const ev = mine();
      const calls = ev.flatMap((e) => (e.type === 'toolCall' ? [{ id: e.toolCallId, name: e.toolName, args: e.args }] : []));
      const results = ev.flatMap((e) => (e.type === 'toolResult' ? [{ id: e.toolCallId, result: e.result, isError: e.isError }] : []));
      const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
      const code = calls.filter((x) => x.name === 'execute_typescript').map((x) => String((x.args as { code?: string })?.code ?? ''));
      const row: Row = {
        題: c.key,
        n,
        秒: Math.round((Date.now() - t0) / 1000),
        答對: new RegExp(`(?<!\\d)${c.total}(?!\\d)`).test(answer),
        步數: calls.length,
        失敗的步驟: results.filter((x) => x.isError || (x.result as { success?: boolean } | null)?.success === false).length,
        計算次數: code.length,
        工具: calls.map((x) => x.name.replace('mastra_workspace_', '')),
        程式: code,
        失敗原因: results
          .filter((x) => x.isError || (x.result as { success?: boolean } | null)?.success === false)
          .map((x) => JSON.stringify(x.result).slice(0, 300)),
        回答: answer,
        錯誤: ev.flatMap((e) => (e.type === 'error' ? [`${e.category}：${e.message}`.slice(0, 200)] : [])),
      };
      rows.push(row);
      console.log(VARIANT, c.key, n, `${row.秒}s`, '對', row.答對, '步', row.步數, '失敗', row.失敗的步驟, '|', answer.replace(/\s+/g, ' ').slice(0, 80));
    }
});
