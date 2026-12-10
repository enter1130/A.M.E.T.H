// 技術驗證 63：計算（Code mode）做進 App 之後，照使用者的流程再問一次結案率
// 技術驗證 62 是在測試裡加工具（2 次 1 次對，錯的那次把每月統計欄逐列加總）；這次用 App 本身的程式（沒有 mock）：
//   讀表工具附各欄幾列有值（filled）、幾種不同的值（distinct），看選錯欄位的情況有沒有改善；
//   讀文件、讀表都讀得到附件的原始檔（/附件 裡只有轉好的文字）
// 流程（MastraService＋ChatQueue、附件、步數上限 20、整理長對話開著）：先附檔問「幫我讀取內容，整理說明」，
//   再問「幫我算一下 2016 年的結案率是多少？」（正確答案 62 張、結案 60 張、96.77%）
// 檔案是使用者的資料：路徑用環境變數 FILE 給，詳細紀錄（含模型寫的程式）只寫到 data/（不進版本控制），out.json 只有數字、工具名稱、答對沒有
// 執行：PowerShell，專案根目錄 $env:FILE='<xlsx 路徑>'; $env:RUNS='3'; npx vitest run -c spikes/63-code-mode-app/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/63-code-mode-app';
const DATA = path.join(DIR, 'data');
const FILE = String(process.env.FILE ?? '');
const RUNS = Number(process.env.RUNS ?? 3);
const FIRST = '幫我讀取內容，整理說明';
const ASK = '幫我算一下 2016 年的結案率是多少？';
const RIGHT = /96\.77|96\.8/;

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
        摘要: { 答對: `${ok}/${rows.length}`, 平均秒: avg('秒'), 第一題平均秒: avg('第一題秒') },
        每次: rows,
      },
      null,
      2,
    ),
  );
});

it('同一個對話：先整理說明，再問結案率（App 的計算工具）', async () => {
  if (!FILE || !fs.existsSync(FILE)) throw new Error('請用 $env:FILE 給試算表的路徑');
  fs.mkdirSync(DATA, { recursive: true });
  for (let n = 1; n <= RUNS; n++) {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike63-'));
    const svc = new MastraService({ dataDir });
    const threadId = `t-app-${n}`;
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
    const calls = ev.flatMap((e) => (e.type === 'toolCall' ? [{ name: e.toolName, args: e.args }] : []));
    const results = ev.flatMap((e) => (e.type === 'toolResult' ? [e.result] : []));
    const firstTools = first.ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : []));
    const fin = ev.find((e) => e.type === 'finish') as { reason?: string } | undefined;
    fs.writeFileSync(
      path.join(DATA, `${threadId}.json`),
      JSON.stringify({ firstSec: first.sec, firstTools, calls, results, answer, finish: fin }, null, 2),
    );
    const names = calls.map((x) => x.name);
    const row = {
      n,
      第一題秒: first.sec,
      第一題工具: firstTools,
      秒: sec,
      結束: fin?.reason ?? '沒結束',
      答對: RIGHT.test(answer),
      工具: names,
    };
    rows.push(row);
    console.log('APP', n, `第一題 ${first.sec}s`, `第二題 ${sec}s`, row.結束, '答對', row.答對, '工具', names.join(','));
  }
}, 3_600_000);
