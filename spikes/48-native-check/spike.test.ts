// 技術驗證 48：App 自己做的三個地方，Mastra 1.86 有沒有原生的可以換（2026-12-08）
// 起因：使用者問「整個系統還有什麼不是原生的」，列出三個可能有原生做法、還沒查過的：
//   A 工具結果整理（tool-output.ts，現在用 AI SDK 的 middleware transformParams）
//   B 回答的時間紀錄（run-timing.ts，照送給畫面的事件記）→ Mastra 的 tracing（@mastra/observability，App 沒裝；只裝在這個資料夾）
//   C 每個對話的排隊（chat-queue.ts）→ Mastra 的 queueMessage
// 只用假模型（不連網、不用公司的 gemma）：這三個都是機制問題，不是模型行為。模型用 App 的 createModel（同一個 middleware）
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/48-native-check/vitest.config.ts，結果在 out.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { z } from 'zod';
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import type { Processor } from '@mastra/core/processors';
import { RequestContext } from '@mastra/core/request-context';
import { createTool } from '@mastra/core/tools';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { Observability } from '@mastra/observability';
import type { LlmConfig } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { createModel } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/48-native-check';
const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync(`${DIR}/out.json`, JSON.stringify(out, null, 2)));

let fake: FakeLlm;
beforeAll(async () => {
  fake = await startFakeLlm({ models: ['fake-model'] });
});
afterAll(async () => fake?.close());

const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'fake',
  model: 'fake-model',
  url: fake.url,
  vision: false,
  reasoning: false,
});

const BIG = 'x'.repeat(60_000) + 'END';
const big = createTool({ id: 'big', description: 'big', inputSchema: z.object({}), execute: async () => BIG });
const ping = createTool({ id: 'ping', description: 'ping', inputSchema: z.object({}), execute: async () => 'pong' });
/** 跟 App 的確認一樣：第一次 suspend，接回時拿到回覆 */
const hold = createTool({
  id: 'hold',
  description: 'hold',
  inputSchema: z.object({}),
  execute: async (_i, ctx) => {
    const a = (ctx as { agent?: { resumeData?: unknown; suspend: (p: unknown) => Promise<void> } }).agent!;
    if (a.resumeData === undefined) {
      await a.suspend({ ask: 1 });
      return { paused: true };
    }
    return 'resumed:' + JSON.stringify(a.resumeData);
  },
});
const calls = (list: unknown[]) => `TOOLCALLS ${JSON.stringify(list)}`;

/** 跟 App 一樣：模型從 requestContext 找（App 用回答 ID 找這次的設定） */
function build(o: { processors?: Processor[]; obs?: Observability } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike48-'));
  const storage = new LibSQLStore({ id: 's48', url: 'file:' + path.join(dir, 'a.db').replace(/\\/g, '/') });
  const memory = new Memory({ storage, options: { generateTitle: false } });
  const models = new Map<string, ReturnType<typeof createModel>>();
  const agent = new Agent({
    id: 'a',
    name: 'a',
    instructions: '測試',
    model: ({ requestContext }) => {
      const key = String(requestContext?.get('rid') ?? '');
      const m = models.get(key);
      if (!m) throw new Error(`找不到這次回答的模型：${key}`);
      return m as never;
    },
    memory,
    tools: { big, ping, hold },
    ...(o.processors ? { inputProcessors: o.processors } : {}),
  });
  agent.__setLogger(noopLogger);
  const mastra = new Mastra({
    agents: { a: agent },
    storage,
    logger: noopLogger,
    ...(o.obs ? { observability: o.obs } : {}),
  });
  const ctx = (rid: string) => {
    models.set(rid, createModel(llm()));
    const c = new RequestContext();
    c.set('rid', rid);
    return c;
  };
  return { agent: mastra.getAgent('a'), memory, ctx, models };
}

const drain = async (s: { fullStream: AsyncIterable<{ type: string; payload?: unknown }> }) => {
  const types: string[] = [];
  for await (const c of s.fullStream) types.push(c.type);
  return types;
};
const lastToolMsgs = (i: number) => {
  const msgs = (fake.requests[i]?.body.messages ?? []) as { role: string; content: unknown }[];
  return msgs.filter((m) => m.role === 'tool').map((m) => String(m.content).length);
};

describe('A 工具結果整理', () => {
  it('A1 內建的 processor 有沒有「依大小截斷工具結果」的', () => {
    const dir = 'node_modules/@mastra/core/dist/processors/processors';
    const names = fs.readdirSync(dir).filter((f) => f.endsWith('.d.ts'));
    const hits = names.filter((f) => /truncat|max.?(chars|length|size)/i.test(fs.readFileSync(path.join(dir, f), 'utf8')));
    out.A1 = { processors: names.map((f) => f.replace('.d.ts', '')), mentionsTruncate: hits };
  });

  it('A2 processLLMRequest：這一輪、舊紀錄的工具結果都改得到，資料庫不動', async () => {
    const seen: number[][] = [];
    const trim: Processor = {
      id: 'trim',
      processLLMRequest: ({ prompt }) => {
        seen.push(prompt.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content).length));
        return {
          prompt: prompt.map((m) =>
            m.role !== 'tool'
              ? m
              : {
                  ...m,
                  content: m.content.map((p) =>
                    p.type === 'tool-result' ? { ...p, output: { type: 'text' as const, value: '（已截斷）' } } : p,
                  ),
                },
          ),
        };
      },
    };
    const { agent, memory, ctx } = build({ processors: [trim] });
    const from = fake.requests.length;
    const mem = { thread: 'tA2', resource: 'r' };
    await drain(await agent.stream(calls([{ name: 'big', args: {} }]), { requestContext: ctx('a2-1'), memory: mem }));
    await drain(await agent.stream('第二題', { requestContext: ctx('a2-2'), memory: mem }));
    const { messages } = await memory.recall({ threadId: 'tA2', resourceId: 'r' });
    const stored = JSON.stringify(messages).includes('END');
    out.A2 = {
      processorSawToolResultChars: seen,
      requestsToolContentLength: fake.requests.slice(from).map((_, k) => lastToolMsgs(from + k)),
      storedStillFull: stored,
    };
  });
});

describe('B tracing（@mastra/observability）', () => {
  type Ev = { type: string; exportedSpan: Record<string, unknown> };
  const evs: Ev[] = [];
  const exporter = {
    name: 'spike',
    exportTracingEvent: async (e: unknown) => void evs.push(e as Ev),
    flush: async () => {},
    shutdown: async () => {},
  };
  const summary = () =>
    evs
      .filter((e) => e.type === 'span_ended')
      .map((e) => {
        const s = e.exportedSpan as {
          type: string;
          name: string;
          traceId: string;
          startTime: Date;
          endTime?: Date;
          attributes?: Record<string, unknown>;
        };
        return {
          type: s.type,
          name: s.name,
          trace: s.traceId.slice(0, 6),
          ms: s.endTime ? new Date(s.endTime).getTime() - new Date(s.startTime).getTime() : null,
          attrs: Object.keys(s.attributes ?? {}),
        };
      });

  it('B1 一次回答（思考＋工具）有哪些 span、時間', async () => {
    const obs = new Observability({ configs: { default: { serviceName: 'spike48', exporters: [exporter as never] } } });
    const { agent, ctx } = build({ obs });
    evs.length = 0;
    await drain(
      await agent.stream(calls([{ name: 'ping', args: {} }]) + ' THINK', {
        requestContext: ctx('b1'),
        memory: { thread: 'tB1', resource: 'r' },
      }),
    );
    await new Promise((r) => setTimeout(r, 300));
    out.B1 = { eventTypes: [...new Set(evs.map((e) => e.type))], spans: summary() };
  });

  it('B2 暫停等確認 → 接回：同一個 trace 嗎、等確認的時間算在哪', async () => {
    const obs = new Observability({ configs: { default: { serviceName: 'spike48', exporters: [exporter as never] } } });
    const { agent, ctx } = build({ obs });
    evs.length = 0;
    const s1 = await agent.stream(calls([{ name: 'hold', args: {} }]), {
      runId: 'run-b2',
      requestContext: ctx('b2'),
      memory: { thread: 'tB2', resource: 'r' },
    });
    const t1 = await drain(s1);
    const toolCallId = (await s1.toolCalls)[0]?.payload?.toolCallId;
    await new Promise((r) => setTimeout(r, 1500));
    const s2 = await agent.resumeStream({ ok: true }, {
      runId: 'run-b2',
      toolCallId,
      requestContext: ctx('b2'),
      memory: { thread: 'tB2', resource: 'r' },
    } as never);
    const t2 = await drain(s2);
    await new Promise((r) => setTimeout(r, 300));
    out.B2 = { firstChunks: t1.slice(-4), resumeChunks: t2.slice(-4), spans: summary() };
  });

  it('B3 思考（reasoning）有沒有自己的 span、時間', async () => {
    const obs = new Observability({ configs: { default: { serviceName: 'spike48', exporters: [exporter as never] } } });
    const { agent, ctx } = build({ obs });
    evs.length = 0;
    await drain(await agent.stream('THINK 請回答', { requestContext: ctx('b3'), memory: { thread: 'tB3', resource: 'r' } }));
    await new Promise((r) => setTimeout(r, 300));
    out.B3 = { spans: summary().filter((s) => !/processor|generic|memory/.test(s.type)) };
  });
});

/** 假模型這段時間收到的請求：每個請求裡 user 訊息的開頭 */
const sentFrom = (from: number) =>
  fake.requests.slice(from).map((r) =>
    ((r.body.messages ?? []) as { role: string; content: unknown }[])
      .filter((m) => m.role === 'user')
      .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).slice(0, 30)),
  );
/** 資料庫裡這個對話的訊息：角色和文字開頭 */
const dump = async (memory: Memory, thread: string) =>
  (await memory.recall({ threadId: thread, resourceId: 'r' })).messages.map((m) => {
    const parts = (m.content as { parts?: { type: string; text?: string }[] }).parts ?? [];
    return `${m.role}：${parts.map((p) => (p.type === 'text' ? (p.text ?? '').slice(0, 20) : `[${p.type}]`)).join(' ')}`;
  });

describe('C 原生的排隊（queueMessage）', () => {
  type Acc = { action: string; runId?: string; output?: { fullStream: AsyncIterable<{ type: string }> } };
  const opts = (ctx: RequestContext, thread: string, runId?: string) => ({
    resourceId: 'r',
    threadId: thread,
    ifIdle: { streamOptions: { requestContext: ctx, memory: { thread, resource: 'r' }, ...(runId ? { runId } : {}) } },
  });
  const settle = (p: Promise<unknown>, ms: number) =>
    Promise.race([
      p.then((x) => x as Acc),
      new Promise<Acc>((r) => setTimeout(() => r({ action: `${ms / 1000} 秒內沒有結果` }), ms)),
    ]).catch((e: Error) => ({ action: `reject：${e.message}` }) as Acc);

  it('C1 同一個對話連送兩則：順序、各自的串流、回答 ID（runId）、模型設定（requestContext）', async () => {
    const { agent, ctx, memory } = build();
    const from = fake.requests.length;
    const log: string[] = [];
    const t0 = Date.now();
    const q1 = agent.queueMessage('第一則 慢', opts(ctx('c1-1'), 'tC1', 'mine-1') as never);
    const q2 = agent.queueMessage('第二則', opts(ctx('c1-2'), 'tC1', 'mine-2') as never);
    const handle = async (name: string, q: typeof q1) => {
      const a = await settle(q.accepted, 20_000);
      log.push(`${name} accepted ${a.action} runId=${a.runId} @${Date.now() - t0}ms`);
      if (a.output) {
        const types = await drain(a.output as never);
        log.push(`${name} 串流結束 @${Date.now() - t0}ms，最後：${types.slice(-2).join(',')}`);
      }
    };
    await Promise.all([handle('1', q1), handle('2', q2)]);
    await new Promise((r) => setTimeout(r, 2000));
    out.C1 = { log, sent: sentFrom(from), stored: await dump(memory, 'tC1') };
  });

  it('C2 第一則用 agent.stream 開始（App 現在的做法），第二則 queueMessage', async () => {
    const { agent, ctx, memory } = build();
    const from = fake.requests.length;
    const log: string[] = [];
    const t0 = Date.now();
    const s1 = await agent.stream('第一則 慢', { requestContext: ctx('c2-1'), memory: { thread: 'tC2', resource: 'r' } });
    const d1 = drain(s1).then(() => log.push(`stream 結束 @${Date.now() - t0}ms`));
    const q2 = agent.queueMessage('第二則', opts(ctx('c2-2'), 'tC2') as never);
    const a = await settle(q2.accepted, 20_000);
    log.push(`queue accepted ${a.action} @${Date.now() - t0}ms`);
    if (a.output) await drain(a.output as never);
    await d1;
    await new Promise((r) => setTimeout(r, 2000));
    out.C2 = { log, sent: sentFrom(from), stored: await dump(memory, 'tC2') };
  });

  it('C3 取消排隊中的', async () => {
    const { agent, ctx, memory } = build();
    const from = fake.requests.length;
    const q1 = agent.queueMessage('第一則 慢', opts(ctx('c3-1'), 'tC3') as never);
    const q2 = agent.queueMessage('第二則', opts(ctx('c3-2'), 'tC3') as never);
    const r = agent.cancelQueuedMessages({ threadId: 'tC3', resourceId: 'r', signalIds: [q2.signal.id] } as never);
    const a1 = await settle(q1.accepted, 20_000);
    if (a1.output) await drain(a1.output as never);
    const a2 = await settle(q2.accepted, 3000);
    await new Promise((r) => setTimeout(r, 2000));
    out.C3 = { cancelled: r, second: a2.action, sent: sentFrom(from), stored: await dump(memory, 'tC3') };
  });

  it('C4 對話停在等確認（suspend）時，再送一則', async () => {
    const { agent, ctx, memory } = build();
    const from = fake.requests.length;
    const s1 = await agent.stream(calls([{ name: 'hold', args: {} }]), {
      requestContext: ctx('c4-1'),
      memory: { thread: 'tC4', resource: 'r' },
    });
    const t1 = await drain(s1);
    const q = agent.queueMessage('等確認時送的', opts(ctx('c4-2'), 'tC4') as never);
    const a = await settle(q.accepted, 5000);
    if (a.output) await drain(a.output as never);
    await new Promise((r) => setTimeout(r, 3000));
    out.C4 = {
      first: t1.slice(-2),
      second: { action: a.action, runId: a.runId, stream: !!a.output },
      sent: sentFrom(from),
      stored: await dump(memory, 'tC4'),
    };
  });
});

