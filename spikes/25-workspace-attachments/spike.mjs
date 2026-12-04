// 技術驗證 25：大附件讓模型自己讀（Mastra Workspace），跟現在的截斷做法（07 §4：每個附件最多 30,000 字）比較
// 一份 61,792 字的文件（300 節），三個問題的答案分別在開頭（第 12 節）、中間（海獺計畫，第 150 節）、結尾（第 290 節）
// A：現在的做法，附件截到 30,000 字放進訊息，沒有工具
// B、B2、B3：訊息放開頭 3,000 字，掛唯讀的 Workspace（LocalFilesystem）；三種只差說明那一句（附件的說明屬性、更主動的說明、Workspace 的 instructions）
// C：不放內容，只用自己結尾的附件標記說檔案在工作區
// 公司的 gemma（伺服器是共用的，量要小）：A 每題 1 次請求，其他每題最多 6 步
// 執行：在專案根目錄 node spikes/25-workspace-attachments/spike.mjs [A|B|B2|B3|C]（不給就跑 A、B）
// 環境變數：ONLY=2 或 ONLY=1,3 只跑那幾題；SHOW=1 印出 Workspace 給系統訊息的指示
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire(process.cwd() + '/package.json');
const load = (m) => import(pathToFileURL(req.resolve(m)).href);
const { Agent } = await load('@mastra/core/agent');
const { Workspace, LocalFilesystem } = await load('@mastra/core/workspace');
const { noopLogger } = await load('@mastra/core/logger');

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const model = { id: `custom/${env.MODEL_ID.replace(/^custom\//, '')}`, url: env.MODEL_URL, apiKey: env.API_KEY };

// ---- 產生文件：300 節會議紀錄，固定亂數，每次一樣 ----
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
  if (i === 150)
    body += '另外，海獺計畫正式延期，延期原因是供應商的分子幫浦交期延到明年三月，試產改到四月以後。';
  sections.push(`第 ${i} 節　${topic}\n會議日期：${date}\n負責人：${owner}\n預算：新台幣 ${budget.toLocaleString('en-US')} 元\n${body}\n`);
}
const doc = `年度專案會議紀錄彙編\n\n${sections.join('\n')}`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws25-'));
const FILE = '會議紀錄彙編.txt';
fs.writeFileSync(path.join(dir, FILE), doc);
console.log(`文件 ${doc.length} 字；第 150 節在第 ${doc.indexOf('第 150 節')} 字、第 290 節在第 ${doc.indexOf('第 290 節')} 字`);

const QS = [
  { q: '第 12 節的負責人是誰？預算多少？', expect: [facts[12].owner, facts[12].budget.toLocaleString('en-US')] },
  { q: '海獺計畫為什麼延期？', expect: ['分子幫浦', '三月'] },
  { q: '第 290 節的會議日期是哪一天？主題是什麼？', expect: [facts[290].date, facts[290].topic] },
];

const INSTR = '你是個人助理，用繁體中文簡短回答。';
const head = (n, note) =>
  `<附件 name="${FILE}" file="${FILE}" kind="text" 說明="${note}">\n${doc.slice(0, n)}\n</附件>\n`;

async function run(mode) {
  const ws =
    mode !== 'A'
      ? new Workspace({ id: 'att', filesystem: new LocalFilesystem({
            basePath: dir,
            readOnly: true,
            ...(mode === 'B3'
              ? { instructions: ({ defaultInstructions }) => defaultInstructions + '\n使用者的大附件只附上開頭；那段找不到答案時，先用 grep 查全文再回答。' }
              : {}),
          }) })
      : undefined;
  const agent = new Agent({ id: 'a' + mode, name: 'a' + mode, instructions: INSTR, model, ...(ws ? { workspace: ws } : {}) });
  agent.__setLogger?.(noopLogger);
  if (process.env.SHOW && ws) console.log('Workspace 指示：\n' + ws.getInstructions());
  const note =
    mode === 'A'
      ? `內容已截斷：原本 ${doc.length} 字，只附上前 30000 字`
      : mode === 'B' || mode === 'B3'
        ? `只附上前 3000 字；全文 ${doc.length} 字在工作區的 ${FILE}，需要時用檔案工具讀`
        : `只附上前 3000 字；全文 ${doc.length} 字在工作區的 ${FILE}，這段找不到答案時先用 grep 或 read_file 查全文，不要直接說沒有`;
  const n = mode === 'A' ? 30_000 : 3_000;
  const rows = [];
  for (const { q, expect } of QS.filter((_, i) => !process.env.ONLY || process.env.ONLY.split(',').includes(String(i + 1)))) {
    const t0 = Date.now();
    let r;
    try {
      // C：不附內容，只說檔案在哪（跟圖片一樣用自己結尾的標記）
      const att =
        mode === 'C'
          ? `<附件 name="${FILE}" file="${FILE}" kind="text" 說明="全文 ${doc.length} 字在工作區的 ${FILE}，用檔案工具讀"/>\n`
          : head(n, note);
      r = await agent.generate([{ role: 'user', content: att + q }], { maxSteps: mode === 'A' ? 1 : 6 });
    } catch (e) {
      console.log(`\n[${mode}] ${q}\n  錯誤：${e.message}`);
      rows.push({ mode, q, ok: false, err: e.message });
      continue;
    }
    const calls = (r.steps ?? []).flatMap((s) => s.toolCalls ?? []).map((c) => {
      const p = c.payload ?? c;
      return `${p.toolName}(${JSON.stringify(p.args ?? p.input)})`;
    });
    const u = r.totalUsage ?? r.usage ?? {};
    const ok = expect.every((e) => r.text.includes(e));
    console.log(`\n[${mode}] ${q}\n  ${ok ? '✓' : '✗'} 期待 ${expect.join('、')}\n  回答：${r.text.trim().replace(/\n+/g, ' ').slice(0, 300)}`);
    console.log(`  步數 ${r.steps?.length ?? '?'}、輸入 ${u.inputTokens ?? '?'} tokens、輸出 ${u.outputTokens ?? '?'}、${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
    for (const c of calls) console.log('  工具：' + c.slice(0, 200));
    rows.push({ mode, q, ok, steps: r.steps?.length, input: u.inputTokens, output: u.outputTokens, sec: (Date.now() - t0) / 1000, calls });
  }
  return rows;
}

const which = process.argv[2] ? [process.argv[2]] : ['A', 'B'];
const all = [];
for (const m of which) all.push(...(await run(m)));
fs.writeFileSync(path.join('spikes/25-workspace-attachments', `out-${which.join('')}.json`), JSON.stringify(all, null, 2));
fs.rmSync(dir, { recursive: true, force: true });
