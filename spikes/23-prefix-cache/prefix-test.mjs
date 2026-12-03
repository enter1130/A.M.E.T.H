// 技術驗證 23：模型伺服器的前綴快取（時間放在最前面 vs 後面），和「連續兩則 user 訊息」能不能用
// 用法（在 spikes/23-prefix-cache 底下）：node prefix-test.mjs
// 模型設定照其他 spike 讀 ../08-mastra-utility/.env（MODEL_ID、API_KEY、MODEL_URL）。總共 3 次請求，每次只要 5 個 token 的回答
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

// 一段長的舊對話（約 3 萬字），開頭加一個隨機字串，確保第一次一定沒有快取
const nonce = Math.random().toString(36).slice(2);
const para = '這是一段測試用的舊對話內容，用來模擬很長的對話紀錄，裡面有工具的結果、檔案的內容、助理的回答等等。';
const history = [];
for (let i = 0; i < 40; i++) {
  history.push({ role: 'user', content: `（${nonce}）第 ${i + 1} 題：` + para.repeat(6) });
  history.push({ role: 'assistant', content: `第 ${i + 1} 題的回答：` + para.repeat(6) });
}
const SYS = '你是一個本機的個人助理，用繁體中文回答。';
const now = (offsetMin) => new Date(Date.now() + offsetMin * 60000).toLocaleString('zh-TW', { hour12: false });

async function ask(label, messages) {
  const t0 = Date.now();
  let first = 0;
  let text = '';
  let usage = null;
  let status = 0;
  let err = '';
  try {
    const r = await fetch(URL_, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + KEY },
      body: JSON.stringify({
        model: MODEL,
        messages,
        max_tokens: 5,
        temperature: 0,
        stream: true,
        stream_options: { include_usage: true },
      }),
    });
    status = r.status;
    if (!r.ok) err = (await r.text()).slice(0, 300);
    else {
      const dec = new TextDecoder();
      let buf = '';
      for await (const chunk of r.body) {
        buf += dec.decode(chunk, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop();
        for (const line of lines) {
          if (!line.startsWith('data:') || line.includes('[DONE]')) continue;
          const j = JSON.parse(line.slice(5));
          const d = j.choices?.[0]?.delta?.content ?? j.choices?.[0]?.delta?.reasoning_content;
          if (d && !first) first = Date.now() - t0;
          if (d) text += d;
          if (j.usage) usage = j.usage;
        }
      }
    }
  } catch (e) {
    err = String(e).slice(0, 300);
  }
  console.log(
    JSON.stringify({
      測試: label,
      HTTP: status,
      第一個字ms: first,
      總共ms: Date.now() - t0,
      prompt_tokens: usage?.prompt_tokens,
      快取的tokens: usage?.prompt_tokens_details?.cached_tokens,
      回答: text,
      錯誤: err || undefined,
    }),
  );
}

// A. 時間放在後面（舊對話之後、提問之前，另一則 user 訊息）：第一次一定沒有快取 → 慢；同時測「連續兩則 user」能不能用
await ask('A 時間在後面（第一次）', [
  { role: 'system', content: SYS },
  ...history,
  { role: 'user', content: `（系統資訊）現在時間：${now(0)}` },
  { role: 'user', content: '你好' },
]);
// B. 一樣，只是時間換了一分鐘：前面整段一樣 → 應該用得到快取、很快
await ask('B 時間在後面（換了時間）', [
  { role: 'system', content: SYS },
  ...history,
  { role: 'user', content: `（系統資訊）現在時間：${now(1)}` },
  { role: 'user', content: '你好' },
]);
// C. 現在的做法：時間在最前面的指示裡，換了時間 → 開頭就不一樣 → 應該又慢
await ask('C 時間在最前面（換了時間）', [
  { role: 'system', content: SYS + `\n現在時間：${now(2)}。` },
  ...history,
  { role: 'user', content: '你好' },
]);
