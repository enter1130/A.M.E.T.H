// 技術驗證 #8：在 Electron 的 utilityProcess 裡跑 Mastra Agent
// 驗證：LibSQL 資料庫、記憶、工具、串流事件、AbortSignal 中止
import path from 'node:path';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { Memory } from '@mastra/memory';
import { LibSQLStore } from '@mastra/libsql';
import { MockLanguageModelV2, simulateReadableStream } from 'ai/test';
import { z } from 'zod';

const port = process.parentPort;
const post = (m) => port.postMessage(m);
const RESOURCE = 'local';

try {
  const dataDir = process.env.SPIKE_DATA_DIR;
  // libsql 的檔案路徑用正斜線，避免 Windows 反斜線被當成跳脫字元
  const dbUrl = 'file:' + path.join(dataDir, 'agent.db').replace(/\\/g, '/');
  const storage = new LibSQLStore({ id: 'spike08', url: dbUrl });
  const memory = new Memory({ storage });

  const getTime = createTool({
    id: 'getTime',
    description: '取得現在的時間',
    inputSchema: z.object({}),
    execute: async () => ({ now: new Date().toISOString() }),
  });

  // 假模型：問「幾點」先呼叫工具；訊息裡有「慢」就慢慢吐很長的字（用來測中止）
  const mock = new MockLanguageModelV2({
    doStream: async ({ prompt }) => {
      const last = prompt[prompt.length - 1];
      const all = JSON.stringify(prompt);
      const usage = { inputTokens: 10, outputTokens: 10, totalTokens: 20 };
      let chunks;
      if (last.role !== 'tool' && JSON.stringify(last).includes('幾點')) {
        chunks = [
          { type: 'stream-start', warnings: [] },
          { type: 'tool-call', toolCallId: 'call-1', toolName: 'getTime', input: '{}' },
          { type: 'finish', finishReason: 'tool-calls', usage },
        ];
      } else {
        const slow = all.includes('慢');
        const text = slow ? '這是一段很長的回答。'.repeat(60) : (last.role === 'tool' ? '現在時間我查到了。' : '好的，這是假模型的回答。');
        const deltas = text.match(/.{1,4}/gsu);
        chunks = [
          { type: 'stream-start', warnings: [] },
          { type: 'text-start', id: 't1' },
          ...deltas.map((d) => ({ type: 'text-delta', id: 't1', delta: d })),
          { type: 'text-end', id: 't1' },
          { type: 'finish', finishReason: 'stop', usage },
        ];
      }
      return { stream: simulateReadableStream({ chunks, chunkDelayInMs: all.includes('慢') ? 80 : 10 }) };
    },
  });

  const mk = (model) => new Agent({ id: 'spike', name: 'spike', instructions: '你是測試用的助理，用繁體中文簡短回答。', model, memory, tools: { getTime } });
  const mockAgent = mk(mock);
  const realAgent = process.env.MODEL_ID && process.env.API_KEY
    ? mk({ id: process.env.MODEL_ID, apiKey: process.env.API_KEY, ...(process.env.MODEL_URL ? { url: process.env.MODEL_URL } : {}) })
    : null;

  const ctrls = new Map();

  port.on('message', async (e) => {
    const m = e.data;
    if (m.cmd === 'send') {
      const ac = new AbortController();
      ctrls.set(m.id, ac);
      const t0 = Date.now();
      const counts = {};
      let text = '';
      try {
        const agent = m.real ? realAgent : mockAgent;
        if (!agent) throw new Error('沒有設定真的模型（.env 的 MODEL_ID、API_KEY）');
        const out = await agent.stream(m.text, {
          memory: { thread: m.threadId, resource: RESOURCE },
          abortSignal: ac.signal,
          maxSteps: 5,
        });
        for await (const ch of out.fullStream) {
          counts[ch.type] = (counts[ch.type] || 0) + 1;
          if (ch.type === 'text-delta') text += ch.payload?.text ?? '';
          post({ id: m.id, ev: ch.type, tool: ch.payload?.toolName });
        }
        post({ id: m.id, ev: 'done', ms: Date.now() - t0, counts, text, aborted: ac.signal.aborted });
      } catch (err) {
        post({ id: m.id, ev: 'error', ms: Date.now() - t0, counts, aborted: ac.signal.aborted, message: String(err?.message || err) });
      } finally {
        ctrls.delete(m.id);
      }
    } else if (m.cmd === 'abort') {
      ctrls.get(m.id)?.abort();
    } else if (m.cmd === 'recall') {
      try {
        const r = await memory.recall({ threadId: m.threadId, resourceId: RESOURCE });
        const threads = await memory.listThreads({ filter: { resourceId: RESOURCE } });
        post({ ev: 'recall', threadId: m.threadId, count: r.messages.length, roles: r.messages.map((x) => x.role), threads: (threads.threads || []).length });
      } catch (err) {
        post({ ev: 'recall', error: String(err?.message || err) });
      }
    } else if (m.cmd === 'crash') {
      process.exit(3); // 模擬 Agent 當掉
    }
  });

  post({ ev: 'ready', pid: process.pid, node: process.versions.node, real: !!realAgent, dbUrl });
} catch (err) {
  post({ ev: 'fatal', message: String(err?.stack || err) });
}
