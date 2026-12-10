// 技術驗證 60：附上大的試算表問統計，助理跑很久、一直找同樣的內容
// 起因：使用者試用 Office 附件（2026-12-09）：附上公司的試算表（xlsx）（2,130 列、21 欄，轉成文字約 35 萬字），
//   問「幫我算一下 2016 年的結案率是多少？」，跑了 13 分鐘、24 步都在呼叫工具；畫面沒顯示「整理之前的對話」，
//   agent.log 卻每隔幾步有一次不帶工具的模型呼叫，送出的內容從 12 萬字掉到 5 萬字。
//   正確答案（程式直接讀檔）：2016 年 62 張、結案 60 張、96.77%；2016 的資料在最前面 62 列（附件訊息裡附的前一段就有）
// 要查的：① 每一步呼叫什麼工具、讀哪一段，是不是重讀 ② 不帶工具的呼叫和內容變少是什麼（Mastra 觀察記憶的原始事件全部記下）
//   ③ 整理長對話關掉時（每次請求帶 observationalMemory: false，跟個人檔案關掉一樣）是不是就不會這樣
// 跟 App 一樣：MastraService＋ChatQueue、附件流程、步數上限 20；模型 gemma（公司的 SGLang）
// 檔案是使用者的資料：路徑用環境變數 FILE 給，內容和詳細紀錄只寫到 data/（不進版本控制），out.json 只有數字、工具名稱、答對沒有（回答全文只在 data/：裡面有公司的數字）
// 執行：PowerShell，專案根目錄 $env:FILE='<xlsx 路徑>'; npx vitest run -c spikes/60-spreadsheet-stats/vitest.config.ts
//   只跑某組：$env:G='ON' 或 'OFF'；次數：$env:RUNS='1'
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { Translator } from '../../packages/core/src/translate.js';

const DIR = 'spikes/60-spreadsheet-stats';
const DATA = path.join(DIR, 'data');
const FILE = String(process.env.FILE ?? '');
const RUNS = Number(process.env.RUNS ?? 1);
const GROUPS = (process.env.G ? process.env.G.split(',') : ['ON', 'OFF']) as ('ON' | 'OFF')[];
const ASK = '幫我算一下 2016 年的結案率是多少？';
const RIGHT = /96\.77|96\.8/;

// Mastra 送出的原始事件：Translator.push 每個都會經過（只記類型和 data-om-* 的資料，不記內容）
const raw: { t: number; type: string; data?: unknown }[] = [];
const push0 = Translator.prototype.push;
Translator.prototype.push = function (chunk) {
  const c = chunk as { type: string; data?: Record<string, unknown> };
  if (c.type.startsWith('data-om-')) {
    const d = c.data ?? {};
    raw.push({
      t: Date.now(),
      type: c.type,
      data: Object.fromEntries(Object.entries(d).filter(([, v]) => typeof v !== 'string' || v.length < 80)),
    });
  } else if (!['text-delta', 'reasoning-delta', 'tool-call-delta', 'tool-call-input-streaming-start'].includes(c.type))
    raw.push({ t: Date.now(), type: c.type });
  return push0.call(this, chunk);
};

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
  const sum = Object.fromEntries(
    GROUPS.map((g) => {
      const r = rows.filter((x) => x.group === g);
      return [
        g,
        {
          答對: `${r.filter((x) => x.答對).length}/${r.length}`,
          平均秒: Math.round(r.reduce((a, x) => a + Number(x.秒), 0) / (r.length || 1)),
          平均工具次數: Math.round(r.reduce((a, x) => a + (x.工具 as unknown[]).length, 0) / (r.length || 1)),
        },
      ];
    }),
  );
  fs.writeFileSync(`${DIR}/out.json`, JSON.stringify({ 正確答案: '62 張、結案 60 張、96.77%', 摘要: sum, 每次: rows }, null, 2));
});

it('整理長對話開著（App 現在）和關掉', async () => {
  if (!FILE || !fs.existsSync(FILE)) throw new Error('請用 $env:FILE 給試算表的路徑');
  fs.mkdirSync(DATA, { recursive: true });
  for (let n = 1; n <= RUNS; n++)
    for (const group of GROUPS) {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike60-'));
      const svc = new MastraService({ dataDir });
      const calls: Row[] = [];
      svc.onModelCall = (t) => calls.push({ ...t, at: Date.now() });
      const threadId = `t-${group.toLowerCase()}-${n}`;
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
      raw.length = 0;
      const t0 = Date.now();
      const r = queue.send({
        text: ASK,
        threadId,
        resourceId: 'p',
        llm: llm(),
        maxSteps: 20,
        nickname: '測試者',
        assistantName: '',
        folders: [],
        appDataDir: dataDir,
        attachments: [{ path: path.join(attDir, file), name: 'sheet.xlsx', kind: 'office', file }],
        ...(group === 'OFF' ? { organizeOff: true } : {}),
      } as AgentChatSendArgs);
      const mine = () => events.filter((e) => e.runId === r.runId);
      // 最多等 20 分鐘
      for (let i = 0; i < 24_000 && !mine().some((e) => e.type === 'finish'); i++)
        await new Promise((x) => setTimeout(x, 50));
      if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
      const ev = mine();
      const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
      const tools = ev.flatMap((e) => (e.type === 'toolCall' ? [{ name: e.toolName, args: e.args }] : []));
      const results = ev.flatMap((e) =>
        e.type === 'toolResult' ? [{ len: JSON.stringify(e.result ?? '').length, err: e.isError }] : [],
      );
      const fin = ev.find((e) => e.type === 'finish') as { reason?: string } | undefined;
      // 詳細的（工具參數、原始事件、回答全文）只寫到 data/
      fs.writeFileSync(
        path.join(DATA, `${threadId}.json`),
        JSON.stringify({ tools, results, calls, raw: [...raw], answer, finish: fin }, null, 2),
      );
      const omTypes = [...new Set(raw.filter((x) => x.type.startsWith('data-om-')).map((x) => x.type))];
      // 參數一樣的工具呼叫算重複
      const seen = new Map<string, number>();
      for (const x of tools) seen.set(JSON.stringify(x), (seen.get(JSON.stringify(x)) ?? 0) + 1);
      const row = {
        group,
        n,
        秒: Math.round((Date.now() - t0) / 1000),
        結束: fin?.reason ?? '沒結束',
        答對: RIGHT.test(answer),
        工具: tools.map((x) => x.name),
        重複的呼叫: [...seen.values()].filter((c) => c > 1).reduce((a, c) => a + c - 1, 0),
        模型呼叫: calls.map((c) => ({ 字: c.promptChars, 工具數: c.tools })),
        觀察記憶事件: omTypes,
        畫面收到整理: ev.filter((e) => e.type === 'organize').length,
      };
      rows.push(row);
      console.log(group, n, `${row.秒}s`, row.結束, '答對', row.答對, '工具', row.工具.length, '重複', row.重複的呼叫, 'OM', JSON.stringify(omTypes));
    }
}, 3_600_000);
