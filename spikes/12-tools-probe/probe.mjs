// 第 3a 階段開始前的探測（不連外部）：
// A. 工具執行到一半按停止：串流是不是等工具結束才結束？工具結果有沒有存？
// B. 附件：圖片、長文字存進資料庫的樣子；下一輪會不會再送一次
// C. 中文 PDF（字型沒有內嵌、用預先定義的編碼 UniCNS-UCS2-H）能不能讀
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { noopLogger } from '@mastra/core/logger';
import { Memory } from '@mastra/memory';
import { LibSQLStore } from '@mastra/libsql';
import { MockLanguageModelV2, simulateReadableStream } from 'ai/test';
import { extractText, getDocumentProxy } from 'unpdf';
import { z } from 'zod';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '../..');
const { startFakeLlm } = await import(pathToFileURL(path.join(ROOT, 'packages/shared/src/node/fake-llm.ts')).href);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe12-'));
const memory = new Memory({ storage: new LibSQLStore({ id: 'p', url: 'file:' + path.join(dir, 'db.db').split(path.sep).join('/') }) });
const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
const out = {};

// ── A. 工具執行到一半按停止 ──
{
  let finished = null;
  const slow = createTool({
    id: 'slow',
    description: '慢慢處理 4 個項目',
    inputSchema: z.object({}),
    execute: async (_in, ctx) => {
      const sig = ctx?.abortSignal;
      let done = 0;
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 400));
        done++;
        if (sig?.aborted) break;
      }
      finished = Date.now();
      return { done, of: 4 };
    },
  });
  let call = 0;
  const model = new MockLanguageModelV2({
    doStream: async () => ({
      stream: simulateReadableStream({
        chunks:
          call++ === 0
            ? [{ type: 'stream-start', warnings: [] }, { type: 'tool-call', toolCallId: 'c1', toolName: 'slow', input: '{}' }, { type: 'finish', finishReason: 'tool-calls', usage }]
            : [{ type: 'stream-start', warnings: [] }, { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: '好了' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: 'stop', usage }],
      }),
    }),
  });
  const agent = new Agent({ id: 'a', name: 'a', instructions: 'x', model, memory, tools: { slow } });
  agent.__setLogger(noopLogger);
  const ac = new AbortController();
  const t0 = Date.now();
  setTimeout(() => ac.abort(), 600);
  const s = await agent.stream('做事', { memory: { thread: 'tA', resource: 'r' }, abortSignal: ac.signal, maxSteps: 3, toolCallConcurrency: 1 });
  const types = [];
  for await (const c of s.fullStream) types.push(c.type);
  const streamEnd = Date.now();
  await new Promise((r) => setTimeout(r, 2000));
  const { messages } = await memory.recall({ threadId: 'tA', resourceId: 'r', perPage: false });
  out.A = {
    chunks: types.join(' '),
    streamEndedMs: streamEnd - t0,
    toolFinishedMs: finished ? finished - t0 : null,
    streamEndedBeforeTool: finished === null || streamEnd < finished,
    saved: messages.map((m) => ({ role: m.role, parts: (m.content.parts ?? []).map((p) => p.type + (p.toolInvocation ? ':' + p.toolInvocation.state + ':' + JSON.stringify(p.toolInvocation.result ?? null) : '')) })),
  };
}

// ── B. 附件：圖片和長文字存進資料庫、下一輪會不會再送 ──
{
  const llm = await startFakeLlm({ key: 'k' });
  const agent = new Agent({ id: 'b', name: 'b', instructions: 'x', model: { id: 'custom/fake-model', url: llm.url, apiKey: 'k' }, memory });
  agent.__setLogger(noopLogger);
  const png = fs.readFileSync(path.join(ROOT, 'node_modules/electron/dist/resources/default_app.asar')).subarray(0, 0); // 只是佔位
  const img = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  void png;
  const longText = '附件內容。'.repeat(6000); // 30,000 字
  await (
    await agent.stream(
      [
        {
          role: 'user',
          content: [
            { type: 'text', text: '看一下這兩個附件' },
            { type: 'image', image: img, mediaType: 'image/png' },
            { type: 'text', text: `<附件 name="報價單.pdf">\n${longText}\n</附件>` },
          ],
        },
      ],
      { memory: { thread: 'tB', resource: 'r' } },
    )
  ).consumeStream();
  await (await agent.stream('第二輪', { memory: { thread: 'tB', resource: 'r' } })).consumeStream();
  const { messages } = await memory.recall({ threadId: 'tB', resourceId: 'r', perPage: false });
  const firstUser = messages.find((m) => m.role === 'user');
  const reqs = llm.requests.filter((r) => r.body.stream);
  out.B = {
    storedParts: (firstUser?.content.parts ?? []).map((p) => ({ type: p.type, size: JSON.stringify(p).length })),
    storedUserMessageBytes: JSON.stringify(firstUser?.content ?? {}).length,
    secondTurnRequestBytes: JSON.stringify(reqs.at(-1)?.body.messages ?? []).length,
    secondTurnHasImage: JSON.stringify(reqs.at(-1)?.body.messages ?? []).includes('image_url'),
    secondTurnHasLongText: JSON.stringify(reqs.at(-1)?.body.messages ?? []).includes('附件內容。附件內容。'),
  };
  await llm.close();
}

// ── C. 中文 PDF：字型沒有內嵌，用 Adobe 預先定義的 CMap（UniCNS-UCS2-H） ──
{
  const text = '台灣夜市報價單';
  const hex = [...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('').toUpperCase();
  const stream = `BT /F1 18 Tf 20 60 Td <${hex}> Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type0 /BaseFont /MSung-Light /Encoding /UniCNS-UCS2-H /DescendantFonts [6 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /MSung-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (CNS1) /Supplement 4 >> /FontDescriptor 7 0 R >>',
    '<< /Type /FontDescriptor /FontName /MSung-Light /Flags 6 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 880 /Descent -120 /CapHeight 880 /StemV 93 >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offs = [];
  objs.forEach((o, i) => {
    offs.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n` + offs.map((n) => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  pdf += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  fs.writeFileSync(path.join(here, 'cjk-noembed.pdf'), Buffer.from(pdf, 'latin1'));
  try {
    const doc = await getDocumentProxy(new Uint8Array(Buffer.from(pdf, 'latin1')));
    const { text: got } = await extractText(doc, { mergePages: true });
    out.C = { expected: text, got: String(got).trim(), ok: String(got).trim() === text };
  } catch (e) {
    out.C = { error: String(e?.message ?? e) };
  }
}

console.log(JSON.stringify(out, null, 2));
fs.writeFileSync(path.join(here, 'probe.json'), JSON.stringify(out, null, 2));
process.exit(0);
