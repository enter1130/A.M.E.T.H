// 從使用者對話紀錄的「複本」重組出那次「搬完沒回答」的請求（用當時的舊指示），存成 user-case-request.json
// 只讀複本、不執行任何工具、不碰使用者的檔案
// 用法：node spikes/13-gemma-template/rebuild-user-case.mjs <資料庫複本資料夾>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Memory } from '@mastra/memory';
import { LibSQLStore } from '@mastra/libsql';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = process.argv[2];
const memory = new Memory({ storage: new LibSQLStore({ id: 'r', url: 'file:' + path.join(dir, 'assistant.db').split(path.sep).join('/') }) });
const r = await memory.listThreads({ perPage: false, orderBy: { field: 'updatedAt', direction: 'DESC' } });
const thread = r.threads.find((t) => t.title === '工具清單與功能說明') ?? r.threads[0];
const { messages } = await memory.recall({ threadId: thread.id, resourceId: thread.resourceId, perPage: false });
// 找到「把原本的pdf移動進去」那一則，取到它的工具結果為止（那次回答之後就沒有文字）
const idx = messages.findIndex((m) => m.role === 'user' && JSON.stringify(m.content).includes('把原本的pdf移動進去'));
const hist = messages.slice(0, idx + 2);

// 當時（2026-11-26 12:2x）的系統指示：舊版，還沒有「使用檔案工具的規則」
const system = [
  '你是使用者的個人助理。用繁體中文（台灣用語）回答，除非使用者用其他語言。回答簡潔、有條理。',
  '現在時間：2026年11月26日 星期四 中午12:31（時區 Asia/Taipei）。',
  '使用者希望你稱呼他「子航」。',
  '你可以用檔案工具讀寫這些資料夾（含子資料夾）：C:/Users/me/Downloads/測試。路徑請用完整路徑，用正斜線 / 分隔。',
].join('\n');

// 轉成 Mastra 送出的 OpenAI 格式（跟 captured/*-request.json 一樣：工具前的文字、tool_calls、tool、工具後的文字分開）
const out = [{ role: 'system', content: system }];
for (const m of hist) {
  const parts = m.content.parts ?? [];
  if (m.role === 'user') {
    out.push({ role: 'user', content: parts.filter((p) => p.type === 'text').map((p) => p.text).join('') });
    continue;
  }
  let text = '';
  for (const p of parts) {
    if (p.type === 'text') text += p.text;
    if (p.type === 'tool-invocation') {
      const ti = p.toolInvocation;
      out.push({ role: 'assistant', content: text || null, tool_calls: [{ id: ti.toolCallId, type: 'function', function: { name: ti.toolName, arguments: JSON.stringify(ti.args) } }] });
      out.push({ role: 'tool', tool_call_id: ti.toolCallId, content: JSON.stringify(ti.result) });
      text = '';
    }
  }
  if (text) out.push({ role: 'assistant', content: text });
}
const tools = JSON.parse(fs.readFileSync(path.join(here, 'captured', '07-request.json'), 'utf8')).tools;
const req = { model: 'gemma4-26b', messages: out, tools, tool_choice: 'auto', stream: true };
fs.writeFileSync(path.join(here, 'user-case-request.json'), JSON.stringify(req, null, 2));
console.log('訊息數', out.length, '｜角色', out.map((x) => x.role + (x.tool_calls ? '[' + x.tool_calls[0].function.name + ']' : '')).join(' → '));
