// 技術驗證 73：計算（Code mode）的四個問題，用 App 本身的程式（沒有 mock）、真的模型量
//   ① 程式把整批明細回傳（結果幾萬字進對話）
//   ② 試算表：把每一列都重複帶的每月統計欄逐列加總（看錯欄位）；總筆數沒說略過空白列
//   ③ 程式裡的 grep、list_files 結果會截斷，拿去算會錯
//   ④ 找檔案多繞幾步（用 . 當路徑、把 external_ 當外面的工具、require）
// 資料全部是程式產生的假資料（形狀照使用者試用時的兩份表），不用任何真的檔案。
// 題目（照 App 的流程：MastraService＋ChatQueue、步數上限 20）：
//   M 維修紀錄.xlsx（附件，授權資料夾裡也有同一份）：讀內容 → 「查看 A03 的相關統計」→「作業者通常是誰」→「總筆數」
//   R 申請單.xlsx（附件）：讀內容 →「2016 年的結案率」
//   G 訂單資料夾的 歷年訂單.csv（45,000 列）：「零件」類別有幾筆
// 執行：PowerShell，專案根目錄 $env:ONLY='M,R,G'; $env:LABEL='基準'; npx vitest run -c spikes/73-code-quality/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';

import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/73-code-quality';
const DATA = path.join(DIR, 'data');
const LABEL = String(process.env.LABEL ?? '基準');
const ONLY = (process.env.ONLY ?? 'M,R,G').split(',');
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

// ---- 假資料 ----
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike73-files-'));
const folder = path.join(root, '文件');
const orders = path.join(root, '訂單');
fs.mkdirSync(folder);
fs.mkdirSync(orders);
/** 固定的亂數（每次跑資料都一樣） */
let seed = 20261210;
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

// M：維修紀錄，3,000 列＋中間 9 列空白；A03 的統計、作業者
const DEVICES = ['A01', 'A02', 'A03', 'A04', 'B01', 'B02', 'B04', 'C01', 'C02', 'D01'];
const REASONS = ['定期保養', '裝置警報停止', '微粒異常', '其他停止', '調查調整'];
const PLACES = ['遮罩', '靶材', '腔體清潔', '閥門', '升降機構', '傳送模組', '其他'];
const KINDS = ['定期保養', '零件更換', '調整', '調查', '動作確認'];
const WORKERS = ['客戶', '王小明', '陳大文', '林美華', '張志強', '李怡君', '未登錄'];
const M = {
  total: 0,
  blank: 9,
  a03: 0,
  workers: {} as Record<string, number>,
  allWorkers: {} as Record<string, number>,
  reasons: {} as Record<string, number>,
};
function maintenanceMd(): string {
  const lines = ['| 作業日 | 裝置 | 模組 | 作業原因 | 作業位置 | 作業種類 | 作業者 | 作業內容 |', '| --- | --- | --- | --- | --- | --- | --- | --- |'];
  const blanks = new Set([343, 359, 402, 611, 698, 699, 700, 898, 1091]);
  for (let i = 0; i < 3000; i++) {
    if (blanks.has(i)) lines.push('|  |  |  |  |  |  |  |  |');
    const dev = pick(DEVICES);
    const reason = pick(REASONS);
    const worker = WORKERS[Math.min(rnd(12), WORKERS.length - 1)]!;
    const day = `2026-${String(rnd(12) + 1).padStart(2, '0')}-${String(rnd(28) + 1).padStart(2, '0')}`;
    const text = `警報代碼 E${1000 + rnd(900)}；確認裝置和晶圓狀態無異常；${pick(PLACES)}拆下檢查後重新安裝並調整位置，測試運轉 ${rnd(20) + 5} 片後交還客戶，後續持續觀察數據`;
    lines.push(`| ${day} | ${dev} | F${rnd(4) + 1} | ${reason} | ${pick(PLACES)} | ${pick(KINDS)} | ${worker} | ${text} |`);
    M.total++;
    M.allWorkers[worker] = (M.allWorkers[worker] ?? 0) + 1;
    if (dev === 'A03') {
      M.a03++;
      M.workers[worker] = (M.workers[worker] ?? 0) + 1;
      M.reasons[reason] = (M.reasons[reason] ?? 0) + 1;
    }
  }
  return lines.join('\n') + '\n';
}

// R：申請單，一張單一列，後面附每月統計（每一列都重複帶當月的申請數、結案數）
const R = { total2016: 0, closed2016: 0 };
function requestMd(): string {
  const rows: { no: string; ym: string; closed: string }[] = [];
  for (const year of [2015, 2016, 2017])
    for (let m = 1; m <= 12; m++) {
      const n = year === 2016 ? [3, 9, 4, 8, 2, 7, 5, 6, 3, 8, 4, 3][m - 1]! : rnd(6) + 2;
      for (let k = 0; k < n; k++) {
        const closed = year === 2016 ? (m === 2 && k < 2 ? '0' : '1') : rnd(10) < 8 ? '1' : '0';
        rows.push({ no: `M${year}${String(m).padStart(2, '0')}${String(k + 1).padStart(2, '0')}`, ym: `${year}${String(m).padStart(2, '0')}`, closed });
      }
    }
  const by = (ym: string) => rows.filter((r) => r.ym === ym);
  R.total2016 = rows.filter((r) => r.ym.startsWith('2016')).length;
  R.closed2016 = rows.filter((r) => r.ym.startsWith('2016') && r.closed === '1').length;
  const lines = ['| 單號 | 年月 | 申請人 | 結案否 | 統計年月 | 申請數 | 結案數 |', '| --- | --- | --- | --- | --- | --- | --- |'];
  for (const r of rows)
    lines.push(`| ${r.no} | ${r.ym} | ${pick(WORKERS.slice(1, 6))} | ${r.closed} | ${r.ym} | ${by(r.ym).length} | ${by(r.ym).filter((x) => x.closed === '1').length} |`);
  return lines.join('\n') + '\n';
}

// G：45,000 列的 CSV
const CATS = ['零件', '耗材', '維修', '運費'];
let partsCount = 0;
const csv = ['訂單編號,日期,類別,金額'];
for (let i = 1; i <= 45000; i++) {
  const cat = CATS[(i * 7 + (i % 5)) % 4]!;
  if (cat === '零件') partsCount++;
  csv.push(`SO-${String(i).padStart(5, '0')},2025-${String((i % 12) + 1).padStart(2, '0')}-${String((i % 28) + 1).padStart(2, '0')},${cat},${100 + ((i * 37) % 900) * 10}`);
}
fs.writeFileSync(path.join(orders, '歷年訂單.csv'), csv.join('\n'));

// F：報表資料夾，24 個月的 CSV 放在三層深的子資料夾（列出工具預設只到兩層）；要先找到全部的檔案才加得對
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

// K：紀錄資料夾，30 個 log，「逾時」出現的次數（同一行可能兩次）和最多的那個檔
const logs = path.join(root, '紀錄');
fs.mkdirSync(logs);
let timeoutCount = 0;
let topLog = { name: '', n: 0 };
for (let i = 1; i <= 30; i++) {
  const name = `機台-${String(i).padStart(2, '0')}.log`;
  const lines: string[] = [];
  let n = 0;
  for (let k = 0; k < 400; k++) {
    const r = rnd(i === 17 ? 6 : 40);
    if (r === 0) {
      lines.push(`2026-11-${String((k % 28) + 1).padStart(2, '0')} 警告 連線逾時，重試後再次逾時`);
      n += 2;
    } else if (r === 1) {
      lines.push(`2026-11-${String((k % 28) + 1).padStart(2, '0')} 警告 回應逾時`);
      n += 1;
    } else lines.push(`2026-11-${String((k % 28) + 1).padStart(2, '0')} 資訊 第 ${k} 批完成，耗時 ${rnd(90) + 10} 秒`);
  }
  timeoutCount += n;
  if (n > topLog.n) topLog = { name, n };
  fs.writeFileSync(path.join(logs, name), lines.join('\n'));
}

const num = (a: string) => a.replace(/[,，\s]/g, '');
type Ask = { text: string; attach?: boolean; ok?: (answer: string) => boolean; note?: (answer: string) => Record<string, unknown> };
type Q = { id: string; file?: () => Promise<string>; name?: string; folders: string[]; asks: Ask[] };
let mFile: Promise<string> | undefined;
let rFile: Promise<string> | undefined;
const QS: Q[] = [
  {
    id: 'M',
    file: () => (mFile ??= xlsx(maintenanceMd(), '維修紀錄.xlsx')),
    name: '維修紀錄.xlsx',
    folders: [folder],
    asks: [
      { text: '閱讀內容', attach: true },
      { text: '查看 A03 的相關統計', ok: (a) => num(a).includes(String(M.a03)) },
      {
        text: '可以幫我查看作業者通常是誰嗎？',
        // 問得模糊：算 A03 的或全部裝置的都算對
        ok: (a) =>
          [M.workers, M.allWorkers].some((w) => {
            const top = Object.entries(w).sort((x, y) => y[1] - x[1])[0]!;
            return a.includes(top[0]) && num(a).includes(String(top[1]));
          }),
      },
      {
        text: '可以幫我算總筆數嗎？全部的，不是 A03',
        ok: (a) => num(a).includes(String(M.total)),
        note: (a) => ({ 提到空白列: /空白|空的列|略過/.test(a) }),
      },
    ],
  },
  {
    id: 'R',
    file: () => (rFile ??= xlsx(requestMd(), '申請單.xlsx')),
    name: '申請單.xlsx',
    folders: [],
    asks: [
      { text: '幫我讀取內容，整理說明', attach: true },
      {
        text: '幫我算一下 2016 年的結案率是多少？',
        ok: (a) => new RegExp(((R.closed2016 / R.total2016) * 100).toFixed(2).replace('.', '\\.').slice(0, -1)).test(a),
      },
    ],
  },
  {
    id: 'G',
    folders: [orders],
    asks: [{ text: '訂單資料夾裡的 歷年訂單.csv，「零件」類別有幾筆？', ok: (a) => num(a).includes(String(partsCount)) }],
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
        note: (a) => ({ 總數對: num(a).includes(String(timeoutCount)), 最多的檔對: a.includes('機台-17') }),
      },
    ],
  },
];

const out = `${DIR}/out-${LABEL}.json`;
const rows: Record<string, unknown>[] = [];

it(`計算的四個問題（${LABEL}）`, async () => {
  fs.mkdirSync(DATA, { recursive: true });
  for (const q of QS.filter((x) => ONLY.includes(x.id)))
    for (let n = 1; n <= TIMES; n++) {
      const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike73-'));
      const svc = new MastraService({ dataDir });
      const threadId = `t-${q.id}-${n}`;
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
        const calls = ev.flatMap((e) => (e.type === 'toolCall' ? [{ name: e.toolName, args: e.args }] : []));
        const results = ev.flatMap((e) =>
          e.type === 'toolResult' ? [{ result: e.result, isError: e.isError, len: (e as { truncated?: { originalLength: number } }).truncated?.originalLength }] : [],
        );
        const fin = ev.find((e) => e.type === 'finish') as { reason?: string } | undefined;
        fs.writeFileSync(
          path.join(DATA, `${LABEL}-${threadId}-${k}.json`),
          JSON.stringify({ ask: ask.text, calls, results, answer, finish: fin }, null, 2),
        );
        if (!ask.ok) continue;
        const code = calls.filter((c) => c.name === 'execute_typescript').map((c) => String((c.args as { code?: string })?.code ?? ''));
        const used = (re: RegExp) => code.some((c) => re.test(c));
        const sizes = results.map((x) => x.len ?? JSON.stringify(x.result ?? '').length);
        const row = {
          題: `${q.id}${k}`,
          次: n,
          問: ask.text.slice(0, 14),
          秒: sec,
          結束: fin?.reason ?? '沒結束',
          答對: ask.ok(answer),
          步數: calls.length,
          失敗的步驟: results.filter((x) => x.isError || (x.result as { success?: boolean } | null)?.success === false).length,
          最大的結果字數: Math.max(0, ...sizes),
          程式裡用了: ['readTable', 'readDocument', 'readText', 'grep', 'list_files', 'file_stat', 'listFiles', 'fileStat'].filter((t) => used(new RegExp(`external_\\w*${t}`))),
          外面叫的工具: calls.filter((c) => c.name !== 'execute_typescript').map((c) => c.name.replace('mastra_workspace_', '')),
          讀文字版: used(/xlsx\.txt/) || calls.some((c) => /xlsx\.txt/.test(JSON.stringify(c.args ?? ''))),
          用點當路徑: used(/path:\s*["']\.["']/),
          寫了require: used(/require\(/),
          在外面叫external: calls.some((c) => c.name.startsWith('external_')),
          讀授權資料夾那份: used(/["'`]\/?文件\//),
          ...(ask.note ? ask.note(answer) : {}),
        };
        rows.push(row);
        fs.writeFileSync(out, `${JSON.stringify({ 改法: LABEL, 每次: rows }, null, 2)}\n`);
        console.log('FINAL', JSON.stringify(row));
      }
    }
}, 7_200_000);
