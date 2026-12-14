// 技術驗證 79：對話紀錄裡有很多 <br>（試算表轉成的文字），gemma 會不會掉進一直寫 <br> 的迴圈
// 起因：2026-12-14 使用者 dev：附了兩個試算表的長對話，上一則回答被打斷（只有思考、沒寫回答），送「繼續」後，
//   思考內容開頭漏出「<|channel>」（gemma 切換思考 / 回答的標記被當成文字），整段回答被當成思考，最後一直寫 <br> 到使用者按停止。
//   那則提問裡試算表轉成的文字有 390 個 <br>（officeparser 把儲存格裡的換行寫成 <br>）。
// 做法：跟 App 一樣用 MastraService＋ChatQueue（深度思考開），對話紀錄是假的（類似的績效報告對話，不用使用者的資料）：
//   附件試算表 → 整理成報告 → 「不太對，要表格」→ 被打斷的回答（只有思考）→ 送「繼續」。
//   A：表格儲存格裡的換行是 <br>（照現在）；B：換成「；」（其他一樣）；C：跟 A 一樣但沒有被打斷的那則（看被打斷有沒有關係）
//   各 RUNS 次、A B C 輪流，每次新對話。寫出 30 個連續的 <br> 就當成迴圈、馬上停止（不讓它一直寫，共用的伺服器）；最多等 4 分鐘
// 量：思考和回答裡有沒有「<|channel」、<br> 幾個、有沒有迴圈、回答是不是空的（全部跑進思考）、結束原因
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/79-br-loop/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/79-br-loop';
const RUNS = Number(process.env.RUNS ?? 8);
const VARIANTS = (process.env.VARIANTS ?? 'A,B,C').split(',') as Variant[];
type Variant = 'A' | 'B' | 'C';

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
const MODEL = String(env.MODEL_ID).replace(/^[^/]+\//, '');
const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: MODEL,
  url,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

let svc: MastraService;
let dataDir: string;
const PROFILE = 'p';
beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike79-'));
  svc = new MastraService({ dataDir });
});

// ---- 假的試算表（績效目標、年度計畫）：儲存格裡有好幾行，officeparser 會寫成 <br> ----
const GOALS = [
  ['工作目標', '30%', ['1-1 維護內部系統穩定運作', '1-2 每月例行備份與還原演練', '1-3 處理使用者的系統問題']],
  ['技術挑戰', '25%', ['2-1 導入語言模型推論服務', '2-2 縮短回應時間', '2-3 建立監控與告警']],
  ['流程改善', '15%', ['3-1 申請表單電子化', '3-2 減少人工核對', '3-3 整理操作手冊']],
  ['協助他人', '15%', ['4-1 協助新進同仁上手', '4-2 跨部門系統諮詢', '4-3 內部教育訓練']],
  ['自我成長', '15%', ['5-1 取得雲端相關證照', '5-2 參加技術研討會', '5-3 閱讀並分享技術文章']],
] as const;
const MONTHS = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];
function sheets(br: string): string {
  const goals =
    '## 工作表：績效目標\n\n| 目標分類 | 權重 | 項目 | 衡量方式 | 自評 |\n| --- | --- | --- | --- | --- |\n' +
    GOALS.map(
      ([k, w, items]) =>
        `| **${k}** | ${w} | ${items.join(br)} | ${items.map((x) => `${x.slice(0, 3)} 完成率`).join(br)} | ${items.map(() => '達成').join(br)} |`,
    ).join('\n');
  const plan =
    '## 工作表：年度計畫\n\n| 月份 | 主要工作 | 預計完成 | 實際狀況 | 備註 |\n| --- | --- | --- | --- | --- |\n' +
    MONTHS.map((m, i) => {
      const g = GOALS[i % GOALS.length]!;
      const items = g[2];
      return `| ${m} | ${items.join(br)} | ${items.map((x) => `${x.slice(0, 3)} 第 ${i + 1} 週`).join(br)} | ${items.map((_, j) => (j % 2 ? '進行中' : '已完成')).join(br)} | ${['無', '需要追蹤', '已回報主管'].join(br)} |`;
    }).join('\n');
  // 一樣的內容重複三次（真的那則有好幾個工作表，390 個 <br>）
  return [goals, plan, plan.replace('年度計畫', '年度計畫（下半年調整）')].join('\n\n');
}
const attach = (name: string, body: string) =>
  `<附件 name="${name}" file="1700000000000-0-${name}" kind="office" 說明="試算表，原檔在 /附件/1700000000000-0-${name}">\n${body}\n</附件>\n`;

const REPORT =
  '好的，測試者。我已經根據您提供的 `績效目標.xlsx` 與 `年度計畫.xlsx` 整理出一份 **2026 年度績效評估報告**：\n\n' +
  '## 一、績效目標達成狀況摘要\n\n| 目標分類 | 權重 | 達成狀況 | 關鍵成果 |\n| --- | --- | --- | --- |\n' +
  GOALS.map(([k, w, items]) => `| ${k} | ${w} | 達成 | ${items[0]} |`).join('\n') +
  '\n\n## 二、詳細績效分析\n\n### 1. 工作目標\n系統全年穩定運作，例行備份皆如期完成。\n\n### 2. 技術挑戰\n完成語言模型推論服務導入。\n\n## 三、後續行動建議\n持續優化監控與自動化。\n\n需要我調整哪個部分嗎？';
const ASK2 =
  '上面不太對，還需要詳細的關鍵成果，例如語言模型推論優化，我需要一個表格列出我實際做的內容，這個部分我自己會一一提供，你要先把表格準備好';
/** 被打斷的回答：只有思考（打草稿），還沒寫回答 */
const CUT_THINK = (br: string) =>
  'The user wants detailed key results tables. They will provide the content themselves. I should prepare table templates under section 二.\n\n' +
  'Draft:\n    ## 二、詳細績效分析\n    ### [技術挑戰] 語言模型推論優化\n    | 具體執行內容 | 達成成果與影響 | 備註 |\n    | :--- | :--- | :--- |\n' +
  `    | (待填寫)${br}(待填寫) | (待填寫) | (待填寫) |\n    ### [工作目標] 系統維運\n    | 具體執行內容 | 達成成果與影響 | 備註 |\n    | :--- | :--- | :--- |\n    | (待填寫) | (待填寫)${br}(待填寫) | (待填寫) |\n\n    *Let's go.*`;

async function seed(threadId: string, v: Variant) {
  const br = v === 'B' ? '；' : '<br>';
  await svc.memory.createThread({ threadId, resourceId: PROFILE, title: '績效自評報告' });
  const t0 = Date.now() - 600_000;
  const turns: [string, unknown[]][] = [
    [
      'user',
      [
        {
          type: 'text',
          text:
            attach('績效目標.xlsx', sheets(br)) +
            attach('年度計畫.xlsx', sheets(br).replace(/工作表：/g, '工作表：計畫-')) +
            '幫我把這兩份資料整理成年度績效報告',
        },
      ],
    ],
    [
      'assistant',
      [
        { type: 'reasoning', reasoning: '', details: [{ type: 'text', text: '整理兩份試算表，寫成報告。' }] },
        { type: 'text', text: REPORT },
      ],
    ],
    ['user', [{ type: 'text', text: ASK2 }]],
    ...(v === 'C'
      ? []
      : ([['assistant', [{ type: 'reasoning', reasoning: '', details: [{ type: 'text', text: CUT_THINK(br) }] }]]] as [
          string,
          unknown[],
        ][])),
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
  return (sheets(br).match(/<br>/g) ?? []).length * 2;
}

const LOOP = /(?:<br>\s*){30}$/;
const maxRun = (s: string) => Math.max(0, ...(s.match(/(?:<br>\s*)+/g) ?? []).map((x) => (x.match(/<br>/g) ?? []).length));

type Row = Record<string, unknown>;
const rows: Row[] = [];

async function once(v: Variant, n: number) {
  const threadId = `t-${v}-${n}`;
  const brInHistory = await seed(threadId, v);
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const args = {
    text: '繼續',
    threadId,
    resourceId: PROFILE,
    llm: llm(),
    maxSteps: 5,
    nickname: '測試者',
    assistantName: '八千代',
    folders: [],
    appDataDir: dataDir,
  } as AgentChatSendArgs;
  const t0 = Date.now();
  const r = queue.send(args);
  let text = '';
  let think = '';
  let looped = false;
  let seen = 0;
  for (let i = 0; i < 4800 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++) {
    await new Promise((x) => setTimeout(x, 50));
    const mine = events.filter((e) => e.runId === r.runId);
    for (const e of mine.slice(seen)) {
      if (e.type === 'text') text += e.text;
      if (e.type === 'reasoning') think += e.text;
    }
    seen = mine.length;
    if (!looped && (LOOP.test(text) || LOOP.test(think))) {
      looped = true;
      queue.stop(r.runId, args);
    }
    if (!looped && Date.now() - t0 > 240_000) queue.stop(r.runId, args);
  }
  const fin = events.find((e) => e.runId === r.runId && e.type === 'finish');
  const row = {
    variant: v,
    n,
    紀錄裡的br: brInHistory,
    結束原因: fin && fin.type === 'finish' ? fin.reason : '（沒結束）',
    秒: Math.round((Date.now() - t0) / 1000),
    迴圈: looped,
    漏出channel: /<\|channel/.test(think + text),
    思考的br: (think.match(/<br>/g) ?? []).length,
    回答的br: (text.match(/<br>/g) ?? []).length,
    最長連續br: maxRun(think + text),
    回答是空的: !text.trim(),
    思考字數: think.length,
    回答字數: text.length,
    思考開頭: think.slice(0, 160),
    回答開頭: text.slice(0, 160),
    思考結尾: think.slice(-160),
  };
  rows.push(row);
  console.log(v, n, row.結束原因, `${row.秒}s`, '迴圈', looped, 'channel', row.漏出channel, 'br', row.思考的br, row.回答的br, '回答字數', row.回答字數);
}

afterAll(() => {
  const sum = (v: string) => {
    const r = rows.filter((x) => x.variant === v);
    const c = (f: (x: Row) => boolean) => `${r.filter(f).length}/${r.length}`;
    return {
      迴圈: c((x) => x.迴圈 === true),
      漏出channel: c((x) => x.漏出channel === true),
      回答有br: c((x) => Number(x.回答的br) > 0),
      思考有br: c((x) => Number(x.思考的br) > 0),
      回答是空的: c((x) => x.回答是空的 === true),
      結束原因: r.map((x) => x.結束原因).join('、'),
    };
  };
  fs.writeFileSync(
    `${DIR}/out.json`,
    JSON.stringify(
      {
        模型: 'gemma（spikes/08 的設定）',
        摘要: Object.fromEntries(VARIANTS.map((v) => [v, sum(v)])),
        每次: rows,
      },
      null,
      2,
    ),
  );
});

it('A（<br>）、B（；）、C（<br>、沒有被打斷的那則）輪流各 RUNS 次', async () => {
  for (let n = 1; n <= RUNS; n++) for (const v of VARIANTS) await once(v, n);
});
