// 技術驗證 51：模型伺服器用各種方式結束回答時，Mastra／AI SDK 給的結束原因、App 畫面顯示什麼
// 起因（2026-12-08）：使用者問行程，第 7 步的思考在句子中間斷掉，App 當成「完成」，沒有任何提示（資料庫：最後一段只有思考、沒有回答）
// 做法：假的 OpenAI 相容伺服器（SSE），照 App 的流程（ChatQueue＋MastraService）送出；問題的文字決定伺服器怎麼結束。
//   記下 Mastra 每一步 finish chunk 的內容（stepResult.reason 等）、App 送給畫面的 finish 事件、重開對話時存下來的樣子
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/51-finish-reason/vitest.config.ts；結果在 out.json
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { Translator } from '../../packages/core/src/translate.js';

const DIR = 'spikes/51-finish-reason';

// 情境：伺服器怎麼結束這一步
type Ending =
  | { kind: 'finish'; reason: string; text?: boolean } // 有 finish_reason，再送 [DONE]
  | { kind: 'done-only' } // 沒有 finish_reason，直接 [DONE]
  | { kind: 'close' }; // 沒有 finish_reason、沒有 [DONE]，連線直接關掉
const SCENARIOS: Record<string, { first?: 'tool'; end: Ending }> = {
  正常完成: { end: { kind: 'finish', reason: 'stop', text: true } },
  只有思考就stop: { end: { kind: 'finish', reason: 'stop' } },
  SGLang的abort: { end: { kind: 'finish', reason: 'abort' } },
  沒有finish就DONE: { end: { kind: 'done-only' } },
  連線直接關掉: { end: { kind: 'close' } },
  輸出上限length: { end: { kind: 'finish', reason: 'length' } },
  工具後abort: { first: 'tool', end: { kind: 'finish', reason: 'abort' } },
  工具後只有思考就stop: { first: 'tool', end: { kind: 'finish', reason: 'stop' } },
  工具後連線直接關掉: { first: 'tool', end: { kind: 'close' } },
};

// ---- 假的模型伺服器 ----
let server: http.Server;
let url = '';
const chunk = (delta: object, finish: string | null = null) =>
  `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'fake', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;

function startServer() {
  server = http.createServer(async (req, res) => {
    const body: Buffer[] = [];
    for await (const c of req) body.push(c as Buffer);
    if (req.method !== 'POST') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ data: [{ id: 'fake' }] }));
    }
    const j = JSON.parse(Buffer.concat(body).toString('utf8')) as {
      stream?: boolean;
      messages: { role: string; content: unknown }[];
    };
    const all = JSON.stringify(j.messages);
    const name = Object.keys(SCENARIOS).find((k) => all.includes(`情境:${k}`));
    // 標題等不是串流的請求
    if (!j.stream || !name) {
      if (!j.stream) {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(
          JSON.stringify({ id: 't', object: 'chat.completion', created: 1, model: 'fake', choices: [{ index: 0, message: { role: 'assistant', content: '標題' }, finish_reason: 'stop' }] }),
        );
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(chunk({ role: 'assistant', content: '好' }));
      res.write(chunk({}, 'stop'));
      return res.end('data: [DONE]\n\n');
    }
    const sc = SCENARIOS[name]!;
    const afterTool = j.messages.at(-1)?.role === 'tool';
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(chunk({ role: 'assistant', reasoning_content: '先想一下，' }));
    if (sc.first === 'tool' && !afterTool) {
      res.write(
        chunk({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'hr_list_events', arguments: '{}' } }] }),
      );
      res.write(chunk({}, 'tool_calls'));
      return res.end('data: [DONE]\n\n');
    }
    res.write(chunk({ reasoning_content: 'Re-parsing events (current time is Dec 8, 2' }));
    const e = sc.end;
    if (e.kind === 'finish') {
      if (e.text) res.write(chunk({ content: '後續行程如下。' }));
      res.write(chunk({}, e.reason));
      return res.end('data: [DONE]\n\n');
    }
    if (e.kind === 'done-only') return res.end('data: [DONE]\n\n');
    // close：不送結尾，直接斷線
    res.socket?.destroy();
  });
  return new Promise<void>((ok) =>
    server.listen(0, '127.0.0.1', () => {
      url = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
      ok();
    }),
  );
}

let svc: MastraService;
let dataDir: string;
const finishChunks: unknown[] = [];

beforeAll(async () => {
  await startServer();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike51-'));
  svc = new MastraService({ dataDir });
  // 記下 Mastra 給 App 的 finish、step-finish chunk（不改行為）
  const orig = Translator.prototype.push;
  vi.spyOn(Translator.prototype, 'push').mockImplementation(function (this: Translator, c) {
    if (c.type === 'finish' || c.type === 'step-finish')
      finishChunks.push({
        type: c.type,
        stepResult: (c.payload as Record<string, unknown> | undefined)?.stepResult,
        finishReason: (c.payload as Record<string, unknown> | undefined)?.finishReason,
        stopCause: (c.payload as Record<string, unknown> | undefined)?.stopCause,
        providerMetadata: (c.payload as Record<string, unknown> | undefined)?.providerMetadata,
      });
    return orig.call(this, c);
  });
});
const rows: Record<string, unknown>[] = [];
afterAll(() => {
  server?.close();
  fs.writeFileSync(`${DIR}/out.json`, JSON.stringify(rows, null, 2));
});

const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: 'fake',
  url,
  vision: false,
  reasoning: true,
});

describe('結束原因', () => {
  for (const name of Object.keys(SCENARIOS))
    it(name, async () => {
      finishChunks.length = 0;
      const events: ChatEvent[] = [];
      const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
        runner: svc.runner,
        resumer: svc.resumer,
        describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
      });
      const r = queue.send({
        text: `情境:${name}`,
        resourceId: 'me',
        llm: llm(),
        maxSteps: 20,
        nickname: '',
        assistantName: '',
        folders: [],
        appDataDir: dataDir,
      } as AgentChatSendArgs);
      for (let i = 0; i < 400 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++)
        await new Promise((x) => setTimeout(x, 50));
      const mine = events.filter((e) => e.runId === r.runId);
      const fin = mine.find((e) => e.type === 'finish');
      const err = mine.find((e) => e.type === 'error');
      const thread = await svc.getThread(r.threadId, 'me');
      const last = thread.at(-1);
      rows.push({
        情境: name,
        Mastra給的: JSON.parse(JSON.stringify(finishChunks)),
        App的finish事件: fin,
        App的錯誤事件: err ?? null,
        存下來的最後一則: last
          ? {
              role: last.role,
              text: last.text,
              有思考: !!last.reasoning || !!last.parts?.some((p) => p.type === 'reasoning'),
              工具: last.parts?.filter((p) => p.type === 'tool').map((p) => (p.type === 'tool' ? p.toolName : '')),
              timing: last.timing,
              error: last.error,
            }
          : null,
      });
    }, 30_000);
});
