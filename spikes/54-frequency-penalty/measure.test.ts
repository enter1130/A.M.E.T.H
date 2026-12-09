// 技術驗證 54：重複懲罰（frequencyPenalty 0.2）會不會讓 gemma 把重複很多次的數字換成別的文字的數字
// 起因：2026-12-09 試用時一個回答把「2026」寫成阿拉伯文、印地文數字，越寫越亂（技術驗證 53 確認跟整理長對話無關）
// 猜測：回答裡 2026、11、12 重複很多次，重複懲罰把這些數字扣分，模型改挑長得像的其他文字的數字
// 做法：跟 App 一樣用 MastraService（深度思考開），對話紀錄用假的（類似的整理影片對話，不用使用者的資料），
//   最後問「這麼麻煩，還是用方案一？」；轉送站只改一個參數：
//   A 照 App（frequency_penalty 0.2）、B 拿掉（0）。各 5 次、A B 交替，每次新對話
// 量：回答和思考裡非 ASCII 的數字（阿拉伯文、印地文、孟加拉文…）幾個、英文的「Wait」幾次、長度、結束原因
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/54-frequency-penalty/vitest.config.ts
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/54-frequency-penalty';
const RUNS = Number(process.env.RUNS ?? 5);
const OUT = process.env.OUT ?? "out.json";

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
let upstream = String(env.MODEL_URL ?? '').replace(/\/+$/, '');
if (!/\/v1$/.test(upstream)) upstream += '/v1';
const MODEL = String(env.MODEL_ID).replace(/^[^/]+\//, '');

// ---- 轉送站：主要請求（串流）的 frequency_penalty 照這次的做法改；記下收到的值 ----
let penalty: number | null = null;
let seenPenalty: unknown[] = [];
let proxy: http.Server;
let proxyUrl = '';
function startProxy() {
  proxy = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    let body = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'POST' && body) {
      const j = JSON.parse(body) as Record<string, unknown>;
      if (j.stream) {
        seenPenalty.push(j.frequency_penalty);
        if (penalty !== null) j.frequency_penalty = penalty;
      }
      body = JSON.stringify(j);
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of Object.entries(req.headers))
      if (typeof v === 'string' && !['host', 'content-length', 'connection'].includes(k)) headers[k] = v;
    const r = await fetch(upstream + String(req.url).replace(/^\/v1/, ''), {
      method: req.method,
      headers,
      ...(req.method === 'POST' ? { body } : {}),
    });
    res.writeHead(r.status, Object.fromEntries(r.headers));
    if (r.body) for await (const c of r.body as unknown as AsyncIterable<Uint8Array>) res.write(c);
    res.end();
  });
  return new Promise<void>((ok) =>
    proxy.listen(0, '127.0.0.1', () => {
      proxyUrl = `http://127.0.0.1:${(proxy.address() as { port: number }).port}/v1`;
      ok();
    }),
  );
}

let svc: MastraService;
let dataDir: string;
const PROFILE = 'p';
beforeAll(async () => {
  await startProxy();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike54-'));
  svc = new MastraService({ dataDir });
});
afterAll(() => proxy?.close());

const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: MODEL,
  url: proxyUrl,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

const FILES = [
  '螢幕錄製 2026-11-27 093012.mp4',
  '螢幕錄製 2026-11-28 141530.mp4',
  '螢幕錄製 2026-12-02 101122.mp4',
  '螢幕錄製 2026-12-02 153045.mp4',
  '螢幕錄製 2026-12-02 170210.mp4',
  '螢幕錄製 2026-12-05 084500.mp4',
];
/** 類似使用者那次的對話（假的內容）：列出影片 → 三個方案 → 選方案二 → 要規則 */
async function seed(threadId: string) {
  await svc.memory.createThread({ threadId, resourceId: PROFILE, title: '整理影片' });
  const t0 = Date.now() - 600_000;
  const turns: [string, unknown[]][] = [
    ['user', [{ type: 'text', text: '我切換到 Videos 資料夾的授權了，你檢查看看如何整理' }]],
    [
      'assistant',
      [
        { type: 'reasoning', reasoning: '', details: [{ type: 'text', text: '列出 /Videos 的內容，整理成方案。' }] },
        {
          type: 'text',
          text:
            '收到！我已經檢查完 `/Videos` 資料夾了。\n\n### 目前目錄現況\n*   **`/Videos/Captures`**：空的。\n*   **`/Videos/螢幕錄製內容`**：6 個 `.mp4`：\n' +
            FILES.map((f) => `    *   \`${f}\``).join('\n') +
            '\n\n### 我建議的整理方案\n#### 方案一：【按月份分類】\n*   `/Videos/2026/11/…mp4`\n*   `/Videos/2026/12/…mp4`\n#### 方案二：【按專案或用途分類】\n#### 方案三：【按檔案大小分類】\n\n你想用哪一個？',
        },
      ],
    ],
    ['user', [{ type: 'text', text: '方案2' }]],
    [
      'assistant',
      [
        { type: 'reasoning', reasoning: '', details: [{ type: 'text', text: '方案二需要使用者給分類規則。' }] },
        {
          type: 'text',
          text: '沒問題！因為我無法直接看影片內容，需要你告訴我每部影片的用途，例如「11/27 那部是會議紀錄」；或者我先建好「會議紀錄、軟體教學、個人紀錄、待分類」四個資料夾。你想用哪種方式？',
        },
      ],
    ],
  ];
  await svc.memory.saveMessages({
    messages: turns.map(([role, parts], i) => ({
      id: `${threadId}-${i}`,
      role,
      threadId,
      resourceId: PROFILE,
      createdAt: new Date(t0 + i * 1000),
      content: { format: 2, parts },
    })) as never,
  });
}

/** 非 ASCII 的十進位數字（阿拉伯文、波斯文、印地文、孟加拉文、全形…） */
const foreignDigits = (s: string) => [...s].filter((c) => /\p{Nd}/u.test(c) && !/[0-9]/.test(c));
const waits = (s: string) => (s.match(/\bwait\b/gi) ?? []).length;

type Row = Record<string, unknown>;
const rows: Row[] = [];

async function once(variant: 'A' | 'B', n: number) {
  penalty = variant === 'A' ? null : 0;
  seenPenalty = [];
  const threadId = `t-${variant}-${n}`;
  await seed(threadId);
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const t0 = Date.now();
  const r = queue.send({
    text: '這麼麻煩，還是用方案一？',
    threadId,
    resourceId: PROFILE,
    llm: llm(),
    maxSteps: 5,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: dataDir,
  } as AgentChatSendArgs);
  for (let i = 0; i < 6000 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++)
    await new Promise((x) => setTimeout(x, 50));
  const mine = events.filter((e) => e.runId === r.runId);
  let text = '';
  let think = '';
  for (const e of mine) {
    if (e.type === 'text') text += e.text;
    if (e.type === 'reasoning') think += e.text;
  }
  const fin = mine.find((e) => e.type === 'finish');
  const fd = foreignDigits(text);
  const row = {
    variant,
    n,
    送出的penalty: variant === 'A' ? seenPenalty : 0,
    結束原因: fin && fin.type === 'finish' ? fin.reason : '（沒結束）',
    秒: Math.round((Date.now() - t0) / 1000),
    回答字數: text.length,
    思考字數: think.length,
    回答的外文數字: fd.length,
    外文數字樣本: [...new Set(fd)].join(''),
    思考的外文數字: foreignDigits(think).length,
    回答Wait: waits(text),
    思考Wait: waits(think),
    回答開頭: text.slice(0, 120),
    回答: text,
  };
  rows.push(row);
  console.log(variant, n, row.結束原因, row.秒 + 's', '字數', row.回答字數, '外文數字', row.回答的外文數字, row.外文數字樣本, 'Wait', row.回答Wait);
}

it('A 照 App（0.2）、B 拿掉（0），交替各 RUNS 次', async () => {
  for (let n = 1; n <= RUNS; n++) {
    await once('A', n);
    await once('B', n);
  }
  const sum = (v: string) => {
    const r = rows.filter((x) => x.variant === v);
    return {
      有外文數字: `${r.filter((x) => Number(x.回答的外文數字) > 0).length}/${r.length}`,
      回答有Wait: `${r.filter((x) => Number(x.回答Wait) > 0).length}/${r.length}`,
      平均回答字數: Math.round(r.reduce((a, x) => a + Number(x.回答字數), 0) / r.length),
      結束原因: r.map((x) => x.結束原因).join('、'),
    };
  };
  fs.writeFileSync(
    `${DIR}/${OUT}`,
    JSON.stringify({ 模型: 'gemma（spikes/08 的設定）', 摘要: { 'A 照 App 0.2': sum('A'), 'B 拿掉 0': sum('B') }, 每次: rows }, null, 2),
  );
});
