// 技術驗證 25 第 2 部分：照 App 實作的設定（07 §4.9），補測兩邊都沒測過的
// 設定跟 packages/core/src/attachments.ts 一樣：大附件只放標記（同一句說明，含「行號不是條號、頁碼」）、
// LocalFilesystem 唯讀、instructions 空字串、只開 4 個讀的工具；有記憶（LibSQL），追問時看得到上一輪的工具結果
// 三件事：① 摘要類的題目 ② 多輪追問（第二輪沒有附件標記）③ 「整理第 87 節」會不會把行號當節號
// 公司的 gemma，4 次 generate（每次最多 8 步）
// 執行：在專案根目錄 node spikes/25-workspace-attachments/app.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire(process.cwd() + '/packages/core/package.json');
const load = (m) => import(pathToFileURL(req.resolve(m)).href);
const { Agent } = await load('@mastra/core/agent');
const { LocalFilesystem, Workspace, WORKSPACE_TOOLS } = await load('@mastra/core/workspace');
const { noopLogger } = await load('@mastra/core/logger');
const { Memory } = await load('@mastra/memory');
const { LibSQLStore } = await load('@mastra/libsql');

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const model = { id: `custom/${env.MODEL_ID.replace(/^custom\//, '')}`, url: env.MODEL_URL, apiKey: env.API_KEY };

// 同一份文件（spike.mjs 的產生方式）
let seed = 25;
const rnd = (n) => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed % n);
const pick = (a) => a[rnd(a.length)];
const NAMES = ['林雅婷', '陳志明', '王怡君', '張家豪', '李佩珊', '黃俊傑', '吳淑芬', '劉建宏', '蔡宜蓁', '楊冠宇', '許美玲', '鄭宗翰'];
const TOPICS = ['真空腔體保養', '濺鍍靶材採購', '產線排程', '客戶驗收', '品質異常處理', '新人訓練', '設備搬遷', '軟體更新', '安全衛生稽核', '庫存盤點'];
const SENTS = [
  '與會人員確認目前進度符合預期，下次會議再追蹤細節。',
  '討論後決定先維持現行做法，等供應商回覆報價再調整。',
  '現場反映交接文件不夠清楚，請負責人補充操作步驟與注意事項。',
  '本週的量測數據已整理完成，偏差在允許範圍內，不需要額外處理。',
  '有人提出可以把部分流程自動化，先評估成本與導入時間。',
  '請各單位在週五前回報需求，彙整後送主管核准。',
  '上次提到的問題已改善，後續觀察兩週再決定是否結案。',
  '會中提醒年底前要完成相關文件歸檔，避免稽核時找不到資料。',
];
const sections = [];
const facts = {};
for (let i = 1; i <= 300; i++) {
  const owner = pick(NAMES);
  const budget = (rnd(90) + 10) * 1000;
  const date = `2026/${String(rnd(12) + 1).padStart(2, '0')}/${String(rnd(28) + 1).padStart(2, '0')}`;
  const topic = pick(TOPICS);
  facts[i] = { owner, budget, date, topic };
  let body = Array.from({ length: 6 }, () => pick(SENTS)).join('');
  if (i === 150) body += '另外，海獺計畫正式延期，延期原因是供應商的分子幫浦交期延到明年三月，試產改到四月以後。';
  sections.push(`第 ${i} 節　${topic}\n會議日期：${date}\n負責人：${owner}\n預算：新台幣 ${budget.toLocaleString('en-US')} 元\n${body}\n`);
}
const doc = `年度專案會議紀錄彙編\n\n${sections.join('\n')}`;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws25b-'));
const FILE = '1764800000000-0-會議紀錄彙編.txt';
const full = path.join(tmp, 'fulltext');
fs.mkdirSync(full);
fs.writeFileSync(path.join(full, FILE), doc);
// 跟 attachments.ts 的 largeNote 同一句
const note =
  `內容太長（${doc.length.toLocaleString('en-US')} 字），沒有附上全文；全文在 ${FILE}，用讀檔、搜尋的工具讀需要的部分；` +
  '要找第幾條、第幾頁，先用搜尋找到那一行（讀檔工具的行號不是文件裡的條號、頁碼）';
const marker = `<附件 name="會議紀錄彙編.txt" file="${FILE}" kind="text" 說明="${note}"/>\n`;

const memory = new Memory({
  storage: new LibSQLStore({ id: 'ws25b', url: 'file:' + path.join(tmp, 'm.db').replace(/\\/g, '/') }),
  options: { messageHistory: { maxTokens: 80_000 } },
});
const workspace = new Workspace({
  id: 'attachments',
  name: '附件',
  filesystem: new LocalFilesystem({ basePath: full, readOnly: true, instructions: '' }),
  tools: {
    enabled: false,
    ...Object.fromEntries(
      [
        WORKSPACE_TOOLS.FILESYSTEM.READ_FILE,
        WORKSPACE_TOOLS.FILESYSTEM.GREP,
        WORKSPACE_TOOLS.FILESYSTEM.LIST_FILES,
        WORKSPACE_TOOLS.FILESYSTEM.FILE_STAT,
      ].map((t) => [t, { enabled: true }]),
    ),
  },
});
const agent = new Agent({ id: 'app', name: 'app', instructions: '你是個人助理，用繁體中文回答。', model, memory, workspace });
agent.__setLogger?.(noopLogger);

async function ask(label, thread, content, expect) {
  const t0 = Date.now();
  const r = await agent.generate(content, { memory: { thread, resource: 'me' }, maxSteps: 8 });
  const calls = (r.steps ?? []).flatMap((s) => s.toolCalls ?? []).map((c) => {
    const p = c.payload ?? c;
    return `${p.toolName}(${JSON.stringify(p.args ?? p.input)})`;
  });
  const u = r.totalUsage ?? r.usage ?? {};
  const ok = expect ? expect.every((e) => r.text.includes(e)) : null;
  console.log(`\n[${label}]${ok === null ? '' : ok ? ' ✓' : ' ✗'}${expect ? ' 期待 ' + expect.join('、') : ''}`);
  console.log(`  回答：${r.text.trim().replace(/\n+/g, ' ').slice(0, 500)}`);
  console.log(`  步數 ${r.steps?.length}、輸入 ${u.inputTokens} tokens、${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
  for (const c of calls) console.log('  工具：' + c.slice(0, 160));
  return { label, ok, steps: r.steps?.length, input: u.inputTokens, calls, text: r.text };
}

const out = [];
out.push(await ask('① 摘要', 't-sum', marker + '幫我整理這份文件的重點', null));
out.push(await ask('② 第一輪', 't-multi', marker + '海獺計畫為什麼延期？', ['分子幫浦']));
out.push(await ask('② 追問（沒有附件標記）', 't-multi', '那第 290 節的會議日期是哪一天？', [facts[290].date]));
out.push(await ask('③ 第 87 節', 't-87', marker + '幫我整理第 87 節', [facts[87].owner, facts[87].date]));
console.log(`\n第 87 節在第 ${doc.slice(0, doc.indexOf('第 87 節')).split('\n').length} 行（不是第 87 行）`);
fs.writeFileSync('spikes/25-workspace-attachments/out-app.json', JSON.stringify(out, null, 2));
fs.rmSync(tmp, { recursive: true, force: true });
