// 第 2a 階段：記錄 Mastra 真正送出的 chunk 順序，給事件翻譯（docs/04）當測試資料
// 用法：在專案根目錄 node spikes/10-mastra-chunks/probe.mjs [real]
// 錯誤情況用本機假伺服器模擬，不連到外部；加 real 才用 .env 的真模型
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { Memory } from '@mastra/memory';
import { LibSQLStore } from '@mastra/libsql';
import { MockLanguageModelV2, simulateReadableStream } from 'ai/test';
import { z } from 'zod';
import { noopLogger } from '@mastra/core/logger';

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'chunks-'));
const memory = new Memory({
  storage: new LibSQLStore({ id: 'probe', url: 'file:' + path.join(tmp, 'db.db').replace(/\\/g, '/') }),
  options: { generateTitle: { emitEvent: true } },
});
const usage = { inputTokens: 3, outputTokens: 5, totalTokens: 8 };
const textChunks = (text, n = 4) => [
  { type: 'stream-start', warnings: [] },
  { type: 'text-start', id: 't' },
  ...text.match(new RegExp(`.{1,${n}}`, 'gsu')).map((d) => ({ type: 'text-delta', id: 't', delta: d })),
  { type: 'text-end', id: 't' },
  { type: 'finish', finishReason: 'stop', usage },
];
const doGenerate = async () => ({ content: [{ type: 'text', text: '測試標題' }], finishReason: 'stop', usage, warnings: [] });
const mockText = (text, delay = 5) =>
  new MockLanguageModelV2({ doGenerate, doStream: async () => ({ stream: simulateReadableStream({ chunks: textChunks(text), chunkDelayInMs: delay }) }) });
const mockAlwaysTool = new MockLanguageModelV2({
  doGenerate,
  doStream: async () => ({
    stream: simulateReadableStream({
      chunks: [
        { type: 'stream-start', warnings: [] },
        { type: 'tool-call', toolCallId: 'c' + Math.random().toString(36).slice(2, 6), toolName: 'ping', input: '{}' },
        { type: 'finish', finishReason: 'tool-calls', usage },
      ],
    }),
  }),
});
const mockReasoning = new MockLanguageModelV2({
  doGenerate,
  doStream: async () => ({
    stream: simulateReadableStream({
      chunks: [
        { type: 'stream-start', warnings: [] },
        { type: 'reasoning-start', id: 'r' },
        { type: 'reasoning-delta', id: 'r', delta: '先想一下' },
        { type: 'reasoning-end', id: 'r' },
        ...textChunks('答案').slice(1),
      ],
    }),
  }),
});
const ping = createTool({ id: 'ping', description: 'ping', inputSchema: z.object({}), execute: async () => ({ ok: true }) });

// 本機假伺服器：依路徑回不同的錯誤
const server = http.createServer((req, res) => {
  const code = Number(req.url.split('/')[1]) || 404;
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message: `fake ${code} error`, type: 'fake', code: String(code) } }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const out = {};
async function run(name, model, opts = {}, { abortAfterMs, tools, prompt = '你好' } = {}) {
  const agent = new Agent({ id: 'p', name: 'p', instructions: '用繁體中文簡短回答。', model, memory, ...(tools ? { tools } : {}) });
  agent.__setLogger(noopLogger);
  const thread = name + '-' + Date.now();
  const ac = new AbortController();
  const t0 = Date.now();
  const chunks = [];
  let thrown = null;
  try {
    if (abortAfterMs) setTimeout(() => ac.abort(), abortAfterMs);
    const s = await agent.stream(prompt, { memory: { thread, resource: 'r' }, abortSignal: ac.signal, ...opts });
    for await (const c of s.fullStream) {
      const keep = { type: c.type, ms: Date.now() - t0 };
      if (['finish', 'step-finish', 'error', 'abort', 'tripwire', 'data-thread-title'].includes(c.type) || c.type.startsWith('data-'))
        keep.payload = JSON.parse(JSON.stringify(c.payload ?? c.data ?? null, (k, v) => (k === 'request' || k === 'requestBodyValues' ? '[略]' : v)));
      if (c.type === 'text-delta' || c.type === 'reasoning-delta') keep.text = c.payload.text;
      chunks.push(keep);
    }
  } catch (e) {
    thrown = { name: e?.name, message: String(e?.message).slice(0, 300), statusCode: e?.statusCode };
  }
  const recalled = await memory.recall({ threadId: thread, resourceId: 'r' }).catch(() => ({ messages: [] }));
  const th = await memory.getThreadById({ threadId: thread }).catch(() => null);
  out[name] = {
    ms: Date.now() - t0,
    sequence: chunks.map((c) => c.type).join(' '),
    chunks,
    thrown,
    saved: recalled.messages.map((m) => ({ role: m.role, text: JSON.stringify(m.content).slice(0, 160) })),
    title: th?.title ?? null,
  };
  console.log('==', name, `${out[name].ms}ms`, thrown ? 'THROW ' + thrown.message : '', '\n  ', out[name].sequence, '\n   title:', out[name].title, ' saved:', out[name].saved.length);
}

const custom = (p) => ({ id: 'custom/x', url: `http://127.0.0.1:${p}`, apiKey: 'KEYVALUE-should-not-appear' });
await run('normal', mockText('你好，這是測試回答。'));
await run('abort', mockText('很長的回答。'.repeat(40), 30), {}, { abortAfterMs: 300 });
await run('stepLimit', mockAlwaysTool, { maxSteps: 2 }, { tools: { ping } });
await run('reasoning', mockReasoning);
for (const code of [401, 403, 404, 429, 500, 503]) await run('http' + code, custom(`${port}/${code}`), { maxRetries: 0 });
await run('http500-retry-default', custom(`${port}/500`));
await run('refused', { id: 'custom/x', url: 'http://127.0.0.1:1/v1', apiKey: 'KEYVALUE-should-not-appear' }, { maxRetries: 0 });
if (process.argv[2] === 'real') {
  const env = Object.fromEntries(
    fs.readFileSync(path.join(here, '../08-mastra-utility/.env'), 'utf8').split(/\r?\n/).filter((l) => /^\w+=/.test(l)).map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1)]),
  );
  const real = { id: env.MODEL_ID, url: env.MODEL_URL, apiKey: env.API_KEY };
  await run('real-normal', real, {}, { prompt: '用一句話介紹台北' });
  await run('real-abort', real, {}, { prompt: '請寫一篇 500 字的文章介紹台灣的夜市', abortAfterMs: 1500 });
}
server.close();
const file = path.join(here, 'chunks.json');
fs.writeFileSync(file, JSON.stringify(out, null, 2).replaceAll(env_key_guard(), '[KEY]'));
console.log('寫到', file);
function env_key_guard() {
  return 'KEYVALUE-should-not-appear';
}
