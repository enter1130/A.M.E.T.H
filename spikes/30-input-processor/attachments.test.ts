// 技術驗證 30：讀附件改用 Mastra 原生的 Input Processor（processInput），送訊息不用等讀完（2026-12-07）
// 起因：現在 Agent 收到 chat.send 先讀完附件才回覆，大 PDF 讀太久就逾時（之前把逾時拉到 120 秒是補丁）。
// Mastra 文件（docs-agents-processors.md、docs-memory-memory-processors.md）：processInput 在回答開始時、送給模型前執行；
// abort() 時不呼叫模型、不存進對話紀錄。這裡驗證：
//   ① 正常：附件在 processInput 裡讀，模型收到 <附件> 文字，對話紀錄存的是讀好的內容（重開舊對話照樣還原附件小卡）
//   ② stream() 不等附件讀完：stream() 回來的時間 vs 讀附件的時間
//   ③ 讀不到（掃描版 PDF）：abort → 串流有 tripwire 事件和原因、模型沒被呼叫、對話紀錄沒存
//   ④ 大附件：全文照舊存到 fulltext 資料夾
//   ⑥ 統一做法（照 Mastra UnsupportedFileHandler 的慣例）：讀不到的附件換成一行說明，回答照常進行、照常存
// 用假的 LLM（OpenAI 相容、串流），不連公司的伺服器
// 執行：PowerShell，在專案根目錄 npx vitest run -c spikes/30-input-processor/vitest.config.ts
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import type { Processor } from '@mastra/core/processors';
import { RequestContext } from '@mastra/core/request-context';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentChatSendArgs } from '../../packages/shared/src/index.js';
import { buildUserInput, splitAttachments } from '../../packages/core/src/mastra-service.js';
import { MAX_CHARS } from '../../packages/tools/src/read.js';

const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync('spikes/30-input-processor/out.json', JSON.stringify(out, null, 2)));

// ---------- 假 LLM：記下每次收到的訊息 ----------
const requests: { messages: { role: string; content: unknown }[] }[] = [];
let llmUrl = '';
const llm = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  if (req.method === 'GET') {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ object: 'list', data: [{ id: 'demo', object: 'model' }] }));
  }
  requests.push({ messages: body.messages ?? [] });
  const usage = { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 };
  if (!body.stream) {
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(
      JSON.stringify({
        id: 'x',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: '標題' }, finish_reason: 'stop' }],
        usage,
      }),
    );
  }
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (delta: object, finish: string | null = null) =>
    res.write(
      `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: 'demo', choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage } : {}) })}\n\n`,
    );
  send({ role: 'assistant', content: '' });
  send({ content: '讀好了。' });
  send({}, 'stop');
  res.end('data: [DONE]\n\n');
});

// ---------- 測試用的檔案 ----------
/** 最小的 PDF：每頁一行英文字（同 packages/tools/src/read.test.ts） */
function makePdf(pages: string[]): Buffer {
  const objs: string[] = [];
  objs.push('<< /Type /Catalog /Pages 2 0 R >>');
  objs.push(`<< /Type /Pages /Kids [${pages.map((_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  pages.forEach((t, i) => {
    const stream = `BT /F1 18 Tf 72 720 Td (${t}) Tj ET`;
    objs.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
    );
    objs.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });
  let s = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(s.length);
    s += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  s += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(s, 'latin1');
}

type Att = AgentChatSendArgs['attachments'];
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike30-'));
const attDir = path.join(root, 'attachments', 'thread-x');
fs.mkdirSync(attDir, { recursive: true });
const file = (name: string, data: Buffer | string) => {
  const p = path.join(attDir, name);
  fs.writeFileSync(p, data);
  return p;
};
const pdf = (name: string, pages: string[]): NonNullable<Att>[number] => ({
  name,
  file: name,
  path: file(name, makePdf(pages)),
  kind: 'pdf',
});

// ---------- 讀附件的 Input Processor ----------
/** 這次回答要讀的附件（App 裡照現在的做法放在 runId 對應的資料，不放 requestContext：暫停時 requestContext 會存進資料庫） */
const pending = new Map<string, { attachments: Att; delayMs: number; lenient?: boolean }>();

/**
 * 統一做法（照 Mastra UnsupportedFileHandler 的慣例）：讀不到的附件換成一行說明，回答照常進行。
 * 用 App 現有的附件標記（說明= 跟大附件同一種），重開舊對話時照樣還原成附件小卡
 */
async function buildLenient(text: string, attachments: Att): Promise<Awaited<ReturnType<typeof buildUserInput>>> {
  const parts: Awaited<ReturnType<typeof buildUserInput>> = [];
  for (const a of attachments ?? []) {
    try {
      parts.push(...(await buildUserInput('', [a])));
    } catch (e) {
      const note = (e as Error).message.replace(/"/g, '＂');
      parts.push({ type: 'text', text: `<附件 name="${a.name}" file="${a.file}" kind="${a.kind}" 說明="${note}"/>\n` });
    }
  }
  if (text.trim()) parts.push({ type: 'text', text });
  return parts;
}
const timeline: Record<string, number> = {};
const RUN = 'runId';

const readAttachments: Processor = {
  id: 'read-attachments',
  async processInput({ messages, messageList, requestContext, abort }) {
    const runId = String(requestContext?.get(RUN) ?? '');
    const job = pending.get(runId);
    if (!job?.attachments?.length) return messageList;
    pending.delete(runId); // 只在第一次讀（接回暫停的回答時不會再讀）
    timeline[`${runId}:readStart`] = Date.now();
    if (job.delayMs) await new Promise((r) => setTimeout(r, job.delayMs)); // 模擬讀很久的大 PDF
    const user = messages.findLast((m) => m.role === 'user');
    if (!user) return messageList;
    const text = user.content.parts
      .filter((p) => p.type === 'text')
      .map((p) => (p as { text: string }).text)
      .join('');
    let parts: Awaited<ReturnType<typeof buildUserInput>>;
    try {
      parts = job.lenient ? await buildLenient(text, job.attachments) : await buildUserInput(text, job.attachments);
    } catch (e) {
      timeline[`${runId}:readEnd`] = Date.now();
      return abort((e as Error).message);
    }
    timeline[`${runId}:readEnd`] = Date.now();
    // 換掉使用者那則：附件在前、使用者的話在最後（07 §4.6 原本的樣子）
    messageList.removeByIds([user.id]);
    messageList.add({ role: 'user', content: parts } as never, 'input');
    return messageList;
  },
};

let agent: Agent;
let memory: Memory;
beforeAll(async () => {
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', r));
  llmUrl = `http://127.0.0.1:${(llm.address() as { port: number }).port}/v1`;
  memory = new Memory({
    storage: new LibSQLStore({ id: 's30', url: 'file:' + path.join(root, 'db.sqlite').replace(/\\/g, '/') }),
    options: { lastMessages: 20 },
  });
  agent = new Agent({
    id: 'a',
    name: 'a',
    instructions: '你是助理。',
    model: { id: 'custom/demo', url: llmUrl, apiKey: 'x' } as never,
    memory,
    inputProcessors: [readAttachments],
  });
  agent.__setLogger(noopLogger);
});
afterAll(() => llm.close());

/** 送一則訊息，記下 stream() 回來的時間、每個事件 */
async function run(runId: string, threadId: string, text: string, attachments: Att, delayMs = 0, lenient = false) {
  pending.set(runId, { attachments, delayMs, lenient });
  const requestContext = new RequestContext();
  requestContext.set(RUN, runId);
  const before = requests.length;
  const t0 = Date.now();
  const stream = await agent.stream(text, { runId, requestContext, memory: { thread: threadId, resource: 'p1' } } as never);
  const streamReturned = Date.now() - t0;
  const types: string[] = [];
  let firstChunk = -1;
  let tripwire: unknown;
  for await (const c of stream.fullStream as AsyncIterable<{ type: string; payload?: unknown }>) {
    if (firstChunk < 0) firstChunk = Date.now() - t0;
    types.push(c.type);
    if (c.type === 'tripwire') tripwire = c.payload;
  }
  const readMs =
    timeline[`${runId}:readEnd`] && timeline[`${runId}:readStart`]
      ? timeline[`${runId}:readEnd`]! - timeline[`${runId}:readStart`]!
      : null;
  const saved = await memory.recall({ threadId, resourceId: 'p1', perPage: false }).catch(() => ({ messages: [] }));
  return {
    streamReturnedMs: streamReturned,
    firstChunkMs: firstChunk,
    readMs,
    types: [...new Set(types)],
    tripwire,
    llmCalls: requests.length - before,
    sentToModel: requests.slice(before).at(0)?.messages.filter((m) => m.role === 'user'),
    savedMessages: saved.messages.map((m) => ({
      role: m.role,
      parts: (m.content.parts ?? []).map((p) => (p.type === 'text' ? (p as { text: string }).text.slice(0, 200) : p.type)),
    })),
  };
}

describe('技術驗證 30：讀附件用 Input Processor', { timeout: 60_000 }, () => {
  it('① ② 正常：模型收到讀好的內容、對話紀錄存讀好的內容；stream() 不等讀附件', async () => {
    const r = await run('run-1', 'thread-1', '幫我看這份', [pdf('報價單.pdf', ['QUOTE-12345'])], 2000);
    out.normal = r;
    expect(r.llmCalls).toBeGreaterThan(0);
    expect(JSON.stringify(r.sentToModel)).toContain('QUOTE-12345');
    expect(JSON.stringify(r.savedMessages)).toContain('<附件 name=\\"報價單.pdf\\"');
  });

  it('③ 讀不到：tripwire 帶原因、模型沒被呼叫、對話紀錄沒存', async () => {
    const r = await run('run-2', 'thread-2', '看這份掃描檔', [pdf('掃描.pdf', [''])]);
    out.unreadable = r;
    expect(r.llmCalls).toBe(0);
    expect(r.types).toContain('tripwire');
    expect(JSON.stringify(r.tripwire)).toContain('掃描.pdf');
    expect(r.savedMessages).toEqual([]);
    // 對話本身有沒有被建出來（有的話側欄會多一個空對話）
    out.unreadableThread = (await memory.getThreadById({ threadId: 'thread-2' })) ?? null;
  });

  it('⑥ 統一做法：讀不到的附件換成一行說明，模型照常回答，提問和回答都存、沒有空對話', async () => {
    const r = await run(
      'run-6',
      'thread-6',
      '比較這兩份',
      [pdf('報價單B.pdf', ['QUOTE-67890']), pdf('掃描2.pdf', [''])],
      0,
      true,
    );
    const thread = await memory.getThreadById({ threadId: 'thread-6' });
    const savedUser = r.savedMessages.find((m) => m.role === 'user');
    const restored = splitAttachments('thread-6', String(savedUser?.parts.join('') ?? ''));
    out.unifiedUnreadable = { ...r, threadExists: !!thread, restored };
    expect(r.llmCalls).toBeGreaterThan(0);
    expect(r.types).not.toContain('tripwire');
    const sent = JSON.stringify(r.sentToModel);
    expect(sent).toContain('QUOTE-67890'); // 讀得到的照樣給
    expect(sent).toContain('「掃描2.pdf」無法讀取'); // 讀不到的換成說明
    expect(r.savedMessages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(restored.attachments.map((a) => a.name)).toEqual(['報價單B.pdf', '掃描2.pdf']); // 重開對話兩張小卡都在
    expect(restored.text).toBe('比較這兩份');
  });

  it('⑤ 圖片：照樣轉成圖片交給模型、存進對話紀錄', async () => {
    // 1×1 的 PNG
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const img = { name: '圖.png', file: '圖.png', path: file('圖.png', png), kind: 'image' as const };
    const r = await run('run-4', 'thread-4', '這是什麼', [img]);
    out.image = r;
    expect(JSON.stringify(r.sentToModel)).toContain('image_url');
    expect(JSON.stringify(r.savedMessages)).toContain('file');
  });

  it('④ 大附件：模型收到標記、全文存到 fulltext 資料夾', async () => {
    const big = pdf('規章.pdf', Array.from({ length: Math.ceil(MAX_CHARS / 40) + 50 }, () => 'X'.repeat(60)));
    const r = await run('run-3', 'thread-3', '摘要第 3 頁', [big]);
    out.large = { ...r, fulltextFiles: fs.readdirSync(path.join(attDir, 'fulltext')) };
    expect(JSON.stringify(r.sentToModel)).toContain('說明=');
    expect(fs.readdirSync(path.join(attDir, 'fulltext')).length).toBe(1);
  });
});
