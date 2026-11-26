// 驗證：工具結果之後補空的思考區塊（B），模型還會不會接著呼叫下一個工具
// 情境：「建立資料夾，然後把 PDF 搬進去」，建立資料夾的結果回來之後，應該接著呼叫 moveFiles
// 用法：node chain-test.mjs（在這個資料夾；先用 render-one.py 產生 chain-prompt-A.txt）
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const env = Object.fromEntries(
  fs
    .readFileSync(path.join(here, '../08-mastra-utility/.env'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^\w+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const base = JSON.parse(fs.readFileSync(path.join(here, 'captured/07-request.json'), 'utf8'));
const ws = 'C:/Users/me/AppData/Local/Temp/cap-ws-IbrjUD';
const created = ws.split('/').join('\\') + '\\測試新建';
const msgs = [
  base.messages[0],
  { role: 'user', content: '在這個資料夾建立「測試新建」資料夾，然後把 20261125161604-0001.pdf 搬進去' },
  { role: 'assistant', content: null, tool_calls: [{ id: 'call_a', type: 'function', function: { name: 'createFolder', arguments: JSON.stringify({ path: ws + '/測試新建' }) } }] },
  { role: 'tool', tool_call_id: 'call_a', content: JSON.stringify({ created }) },
];
fs.writeFileSync(path.join(here, 'chain-request.json'), JSON.stringify({ model: base.model, messages: msgs, tools: base.tools }));
execFileSync('uv', ['run', '--quiet', '--with', 'jinja2', 'python', 'render-one.py', 'chain-request.json', 'chain-prompt-A.txt'], { cwd: here, stdio: 'inherit' });
const A = fs.readFileSync(path.join(here, 'chain-prompt-A.txt'), 'utf8');
const model = env.MODEL_ID.replace(/^custom\//, '');
for (const [k, prompt] of [
  ['A（現在的樣板）', A],
  ['B（工具結果後補空的思考區塊）', A + '<|channel>thought\n<channel|>'],
]) {
  console.log('==', k);
  for (let i = 1; i <= 5; i++) {
    const r = await fetch(env.MODEL_URL + '/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.API_KEY}` },
      body: JSON.stringify({ model, prompt, max_tokens: 400, skip_special_tokens: false, stream: false }),
    });
    const t = (await r.json()).choices?.[0]?.text ?? '';
    const called = t.includes('<|tool_call>call:moveFiles');
    const think = t.includes('<|channel>') ? (t.includes('<channel|>') ? '思考有開有關' : '【思考沒關】') : '沒開思考';
    console.log(i, called ? '呼叫了 moveFiles' : '【沒呼叫下一個工具】', think, JSON.stringify(t.slice(0, 120)));
  }
}
