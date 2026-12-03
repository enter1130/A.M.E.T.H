// 技術驗證 23 加測：時間從「最前面的指示」移到「這次提問前面」之後，模型用時間的回答還對不對
// 用法（在 spikes/23-prefix-cache 底下）：node time-test.mjs
// 模型設定照其他 spike 讀 ../08-mastra-utility/.env。用一個假的時間（跟今天不同，模型猜不到），長對話後面問 3 個要用到時間的問題，
// 兩種放法各問一次：總共 6 次請求，每次最多 80 個 token；不開思考（跟 App 關掉深度思考時一樣）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = Object.fromEntries(
  fs
    .readFileSync(path.join(here, '../08-mastra-utility/.env'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^\w+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const URL_ = env.MODEL_URL.replace(/\/$/, '') + '/chat/completions';
const MODEL = env.MODEL_ID.replace(/^custom\//, '');
const KEY = env.API_KEY;

// 假的現在時間：2025/3/14（星期五）下午 3:47，台北。格式跟 App（runContext / 原本的 runInstructions）一樣
const tz = 'Asia/Taipei';
const fake = new Date('2025-03-14T15:47:00+08:00');
const timeText = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'full', timeStyle: 'short', timeZone: tz }).format(fake);
const TIME_OLD = `現在時間：${timeText}（時區 ${tz}）。`;
const TIME_NEW = `（App 附上的資訊，不是使用者說的）現在時間：${timeText}（時區 ${tz}）。`;
const SYS = '你是一個本機的個人助理，用繁體中文回答。請稱呼使用者「小明」（這是使用者，不是你）。目前的設定可以看圖片。';

// 長的舊對話（約 3 萬字）：內容跟時間無關，模擬聊了很久之後才問
const para = '這是一段測試用的舊對話內容，用來模擬很長的對話紀錄，裡面有工具的結果、檔案的內容、助理的回答等等。';
const history = [];
for (let i = 0; i < 40; i++) {
  history.push({ role: 'user', content: `第 ${i + 1} 題：` + para.repeat(6) });
  history.push({ role: 'assistant', content: `第 ${i + 1} 題的回答：` + para.repeat(6) });
}

// 問題和正確答案（答案裡要出現的字）
const QUESTIONS = [
  { q: '今天幾月幾號、星期幾？只回答日期和星期。', ok: [/3\s*月\s*14|3\/14|03-14/, /星期五|週五|禮拜五/] },
  { q: '現在幾點？只回答時間。', ok: [/15[:：]47|下午\s*3[:：點]\s*47|3[:：]47/] },
  {
    q: '提醒我 90 分鐘後喝水。只回覆提醒的確切時間，格式 YYYY-MM-DD HH:mm。',
    ok: [/2025-03-14\s*17[:：]17/],
  },
];

async function ask(messages) {
  const r = await fetch(URL_, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY },
    body: JSON.stringify({ model: MODEL, messages, max_tokens: 80, temperature: 0 }),
  });
  if (!r.ok) return { err: `HTTP ${r.status} ${(await r.text()).slice(0, 200)}` };
  const j = await r.json();
  return { text: (j.choices?.[0]?.message?.content ?? '').trim() };
}

const rows = [];
for (const { q, ok } of QUESTIONS) {
  for (const [label, build] of [
    ['最前面（舊）', () => [{ role: 'system', content: SYS + '\n' + TIME_OLD }, ...history, { role: 'user', content: q }]],
    ['提問前面（新）', () => [{ role: 'system', content: SYS }, ...history, { role: 'user', content: TIME_NEW }, { role: 'user', content: q }]],
  ]) {
    const r = await ask(build());
    const pass = !r.err && ok.every((re) => re.test(r.text));
    rows.push({ 問題: q.slice(0, 12), 時間放在: label, 對: pass, 回答: (r.text ?? r.err).replace(/\n/g, ' ').slice(0, 80) });
    console.log(JSON.stringify(rows.at(-1)));
  }
}
console.log(`\n假的現在時間：${timeText}`);
console.log(`最前面（舊）：${rows.filter((r) => r.時間放在.startsWith('最前面') && r.對).length}/3 對；提問前面（新）：${rows.filter((r) => r.時間放在.startsWith('提問') && r.對).length}/3 對`);
