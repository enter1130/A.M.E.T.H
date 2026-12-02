// 技術驗證 21 第 2 段（09 §21 決定 ⑥）：換掉 ApprovalGate 之前要確認的事。假 LLM，不連外。
//   A. 只註冊一個 Agent，每次呼叫才帶模型（requestContext）、工具（toolsets）、指示；用我們自己的回答 ID 當 runId
//   B. 模擬 App 重開：新的一套重建工具，resumeStream 接回同一個 runId，工具拿到回覆
//   C. 一步裡兩個工具、toolCallConcurrency: 1：第一個暫停時，第二個不會先跑
//   D. 暫停中按停止：怎麼結束、暫停的狀態會不會留著
//   E. 拒絕：工具回「使用者拒絕」，助理接著回答
// 執行：在專案根目錄 npx vitest run --config spikes/21-suspend/vitest.config.ts spikes/21-suspend/part2.test.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { RequestContext } from '@mastra/core/request-context';
import { createTool } from '@mastra/core/tools';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { startFakeLlm } from '../../packages/shared/src/node/fake-llm.js';

let llm: Awaited<ReturnType<typeof startFakeLlm>>;
beforeAll(async () => {
  llm = await startFakeLlm({ key: 'k', models: ['fake-model'] });
});
afterAll(() => llm.close());

/** 一套：同一個資料庫檔案 → 記憶、一個註冊的 Agent（模型從 requestContext 拿） */
function build(dbFile: string) {
  const storage = new LibSQLStore({ id: 'spike21b', url: 'file:' + dbFile.replace(/\\/g, '/') });
  const memory = new Memory({ storage, options: { generateTitle: false } });
  const agent = new Agent({
    id: 'assistant',
    name: 'assistant',
    instructions: '你是助理。',
    model: ({ requestContext }) => requestContext.get('model') as never,
    memory,
  });
  const mastra = new Mastra({ agents: { assistant: agent }, storage });
  return { agent: mastra.getAgent('assistant'), memory };
}

/** 這次回答的工具（每次呼叫都重建，像 App 每次依設定建工具）：要問就暫停，繼續時看回覆 */
function tools(seen: unknown[]) {
  const mk = (id: string) =>
    createTool({
      id,
      description: id,
      inputSchema: z.object({ x: z.string() }),
      suspendSchema: z.object({ ask: z.string() }),
      resumeSchema: z.object({ decision: z.enum(['allow', 'deny']), content: z.string().optional() }),
      execute: async (input, ctx) => {
        const a = ctx?.agent;
        if (!a?.resumeData) {
          seen.push({ [id]: '暫停', input });
          await a?.suspend({ ask: `${id}：${input.x}` });
          return { suspended: true };
        }
        seen.push({ [id]: a.resumeData });
        return a.resumeData.decision === 'allow' ? { done: input.x, content: a.resumeData.content } : '使用者拒絕了這個操作';
      },
    });
  return { t: { toolA: mk('toolA'), toolB: mk('toolB') } };
}

const ctxFor = () => {
  const rc = new RequestContext();
  rc.set('model', { id: 'custom/fake-model', url: llm.url, apiKey: 'k' });
  return rc;
};

const drain = async (s: { fullStream: AsyncIterable<{ type: string; payload?: unknown }> }) => {
  const types: string[] = [];
  let suspended: { toolCallId?: string; toolName?: string } | null = null;
  let text = '';
  for await (const c of s.fullStream) {
    types.push(c.type);
    const p = c.payload as Record<string, unknown> | undefined;
    if (c.type === 'tool-call-suspended') suspended = p as never;
    if (c.type === 'text-delta') text += String(p?.text ?? '');
  }
  return { types: [...new Set(types)], suspended, text };
};

const tmpDb = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spike21b-')), 'a.db');
const call = (...names: string[]) =>
  `TOOLCALLS ${JSON.stringify(names.map((name, i) => ({ name, args: { x: `第${i + 1}個` } })))}`;

describe('技術驗證 21 第 2 段', () => {
  it('A＋B：一個註冊的 Agent、每次帶工具和模型；用我們的回答 ID；重開後重建工具接回', { timeout: 60_000 }, async () => {
    const db = tmpDb();
    const seen: unknown[] = [];
    const A = build(db);
    const mem = { thread: 'th-a', resource: 'p1' };
    const s1 = await A.agent.stream(call('toolA'), {
      runId: 'run-ours-1',
      memory: mem,
      toolsets: tools(seen),
      requestContext: ctxFor(),
      instructions: '這次的指示',
      maxSteps: 4,
    });
    const r1 = await drain(s1 as never);
    const { runs } = await A.agent.listSuspendedRuns({ threadId: 'th-a', resourceId: 'p1' });
    console.log('A. 暫停：', JSON.stringify({ 事件: r1.types, runId: (s1 as never as { runId: string }).runId, 找到: runs.map((r) => r.runId) }));

    // 重開：新的一套，工具重建
    const seen2: unknown[] = [];
    const B = build(db);
    const again = await B.agent.listSuspendedRuns({ threadId: 'th-a', resourceId: 'p1' });
    const s2 = await B.agent.resumeStream(
      { decision: 'allow', content: '改過的內容' },
      {
        runId: 'run-ours-1',
        toolCallId: r1.suspended?.toolCallId,
        memory: mem,
        toolsets: tools(seen2),
        requestContext: ctxFor(),
        maxSteps: 4,
      } as never,
    );
    const r2 = await drain(s2 as never);
    const msgs = (await B.memory.recall({ threadId: 'th-a', resourceId: 'p1' })).messages;
    const left = await B.agent.listSuspendedRuns({ threadId: 'th-a', resourceId: 'p1' });
    console.log('B. 重開後接回：', JSON.stringify({ 找到: again.runs.map((r) => r.runId), 事件: r2.types, 工具看到: seen2, 回答: r2.text.slice(0, 30), 紀錄: msgs.map((m) => m.role).join(','), 還有暫停的: left.runs.length }));

    expect(runs.map((r) => r.runId)).toEqual(['run-ours-1']);
    expect(again.runs.map((r) => r.runId)).toEqual(['run-ours-1']);
    expect(seen2).toEqual([{ toolA: { decision: 'allow', content: '改過的內容' } }]);
    expect(left.runs.length).toBe(0);
  });

  it('C：一步兩個工具、一次一個：第一個暫停時第二個不會先跑；接回後第二個也暫停', { timeout: 60_000 }, async () => {
    const db = tmpDb();
    const seen: unknown[] = [];
    const A = build(db);
    const mem = { thread: 'th-c', resource: 'p1' };
    const base = { memory: mem, toolsets: tools(seen), requestContext: ctxFor(), maxSteps: 6, toolCallConcurrency: 1 };
    const s1 = await A.agent.stream(call('toolA', 'toolB'), { runId: 'run-c', ...base } as never);
    const r1 = await drain(s1 as never);
    const after1 = [...seen];
    const s2 = await A.agent.resumeStream({ decision: 'allow' }, { runId: 'run-c', toolCallId: r1.suspended?.toolCallId, ...base } as never);
    const r2 = await drain(s2 as never);
    console.log('C. 第一次暫停時工具看到：', JSON.stringify(after1), '｜接回後：', JSON.stringify({ 事件: r2.types, 暫停: r2.suspended?.toolName, 工具看到: seen }));
    expect(after1).toEqual([{ toolA: '暫停', input: { x: '第1個' } }]);
  });

  it('D：暫停中按停止（繼續時帶已經中止的 abortSignal）：怎麼結束、暫停的狀態還在不在', { timeout: 60_000 }, async () => {
    const db = tmpDb();
    const seen: unknown[] = [];
    const A = build(db);
    const mem = { thread: 'th-d', resource: 'p1' };
    const s1 = await A.agent.stream(call('toolA'), { runId: 'run-d', memory: mem, toolsets: tools(seen), requestContext: ctxFor(), maxSteps: 4 } as never);
    const r1 = await drain(s1 as never);
    const ac = new AbortController();
    ac.abort();
    let err = '';
    let r2: Awaited<ReturnType<typeof drain>> | null = null;
    try {
      const s2 = await A.agent.resumeStream({ decision: 'deny' }, { runId: 'run-d', toolCallId: r1.suspended?.toolCallId, memory: mem, toolsets: tools(seen), requestContext: ctxFor(), maxSteps: 4, abortSignal: ac.signal } as never);
      r2 = await drain(s2 as never);
    } catch (e) {
      err = String((e as Error).message).slice(0, 120);
    }
    const left = await A.agent.listSuspendedRuns({ threadId: 'th-d', resourceId: 'p1' });
    const msgs = (await A.memory.recall({ threadId: 'th-d', resourceId: 'p1' })).messages;
    console.log('D. 停止：', JSON.stringify({ 錯誤: err, 事件: r2?.types, 工具看到: seen, 還有暫停的: left.runs.length, 紀錄: msgs.map((m) => m.role).join(',') }));
  });

  it('E：拒絕：工具回「使用者拒絕」，助理接著回答，沒有暫停的了', { timeout: 60_000 }, async () => {
    const db = tmpDb();
    const seen: unknown[] = [];
    const A = build(db);
    const mem = { thread: 'th-e', resource: 'p1' };
    const base = { memory: mem, toolsets: tools(seen), requestContext: ctxFor(), maxSteps: 4 };
    const s1 = await A.agent.stream(call('toolA'), { runId: 'run-e', ...base } as never);
    const r1 = await drain(s1 as never);
    const s2 = await A.agent.resumeStream({ decision: 'deny' }, { runId: 'run-e', toolCallId: r1.suspended?.toolCallId, ...base } as never);
    const r2 = await drain(s2 as never);
    const left = await A.agent.listSuspendedRuns({ threadId: 'th-e', resourceId: 'p1' });
    console.log('E. 拒絕：', JSON.stringify({ 事件: r2.types, 工具看到: seen, 回答: r2.text.slice(0, 30), 還有暫停的: left.runs.length }));
    expect(left.runs.length).toBe(0);
  });
});
