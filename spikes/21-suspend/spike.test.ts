// 技術驗證 21：Mastra 原生的「工具暫停、等使用者回傳資料、再繼續」能不能取代自己的確認機制（09 §19 之後的討論）
// 假 LLM，不連外。驗：
//   1. 工具 suspend(草稿)：串流有沒有 tool-call-suspended（帶草稿）、這次怎麼結束、runId
//   2. resumeStream(改好的內容)：工具收到改好的內容（resumeData）、助理接著回答
//   3. 對話紀錄：存成幾則回答
//   4. 模擬 App 重開：新的 Agent、新的資料庫連線 → listSuspendedRuns 找得到 → 接著繼續
// 執行：在專案根目錄 npx vitest run --config spikes/21-suspend/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { startFakeLlm } from '../../packages/shared/src/node/fake-llm.js';

const draftSchema = z.object({ name: z.string(), time: z.string() });

/** 建一套：資料庫（同一個檔案）、記憶、Agent、Mastra（暫停的狀態存在 Mastra 的 storage） */
function build(dbFile: string, llmUrl: string, seen: unknown[]) {
  const url = 'file:' + dbFile.replace(/\\/g, '/');
  const storage = new LibSQLStore({ id: 'spike21', url });
  const memory = new Memory({ storage, options: { generateTitle: false } });
  const createTask = createTool({
    id: 'createTask',
    description: '建立任務（使用者確認、可以改）',
    inputSchema: draftSchema,
    suspendSchema: z.object({ draft: draftSchema }),
    resumeSchema: z.object({ ok: z.boolean(), draft: draftSchema.optional() }),
    execute: async (input, ctx) => {
      const a = ctx?.agent;
      if (!a?.resumeData) {
        seen.push({ 暫停: input });
        await a?.suspend({ draft: input });
        return { suspended: true };
      }
      seen.push({ 繼續: a.resumeData });
      return a.resumeData.ok ? { saved: a.resumeData.draft } : { cancelled: true };
    },
  });
  const agent = new Agent({
    id: 'spike21',
    name: 'spike21',
    instructions: '你是助理。',
    model: { id: 'custom/fake-model', url: llmUrl, apiKey: 'k' } as never,
    memory,
    tools: { createTask },
  });
  const mastra = new Mastra({ agents: { spike21: agent }, storage });
  return { agent: mastra.getAgent('spike21'), memory };
}

const drain = async (s: { fullStream: AsyncIterable<{ type: string; payload?: unknown }> }) => {
  const types: string[] = [];
  let suspended: unknown = null;
  let text = '';
  let finish: unknown = null;
  for await (const c of s.fullStream) {
    types.push(c.type);
    const p = c.payload as Record<string, unknown> | undefined;
    if (c.type === 'tool-call-suspended') suspended = p;
    if (c.type === 'text-delta') text += String(p?.text ?? '');
    if (c.type === 'finish') finish = (p as { stepResult?: { reason?: string } })?.stepResult?.reason ?? p;
  }
  return { types: [...new Set(types)], suspended, text, finish };
};

it('Mastra 原生的暫停 / 繼續（含模擬 App 重開）', { timeout: 60_000 }, async () => {
  const llm = await startFakeLlm({ key: 'k', models: ['fake-model'] });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike21-'));
  const db = path.join(dir, 'a.db');
  try {
    const seen: unknown[] = [];
    const A = build(db, llm.url, seen);
    const mem = { thread: 'th-1', resource: 'p1' };
    const call = `TOOLCALLS ${JSON.stringify([{ name: 'createTask', args: { name: '週報', time: '16:00' } }])}`;

    // 1. 暫停
    const s1 = await A.agent.stream(call, { memory: mem, maxSteps: 4 });
    const r1 = await drain(s1 as never);
    const runId = (s1 as unknown as { runId: string }).runId;
    const sp = r1.suspended as { toolCallId?: string; suspendPayload?: unknown } | null;
    console.log('1. 暫停：', JSON.stringify({ 事件: r1.types, 暫停: r1.suspended, 結束: r1.finish, runId }));
    const msgs1 = (await A.memory.recall({ threadId: 'th-1', resourceId: 'p1' })).messages;
    console.log('   暫停後的對話紀錄：', msgs1.map((m) => m.role).join(','));

    // 4. 模擬 App 重開：新的一套（同一個資料庫檔案），找暫停的
    const seen2: unknown[] = [];
    const B = build(db, llm.url, seen2);
    const { runs } = await B.agent.listSuspendedRuns({ threadId: 'th-1', resourceId: 'p1' });
    console.log('4. 重開後找暫停的：', JSON.stringify(runs.map((r) => ({ runId: r.runId, tools: r.toolCalls }))));

    // 2. 繼續（用重開後的那一套）：改過的內容
    const s2 = await B.agent.resumeStream(
      { ok: true, draft: { name: '週報（改過）', time: '17:00' } },
      { runId, toolCallId: sp?.toolCallId, memory: mem, maxSteps: 4 } as never,
    );
    const r2 = await drain(s2 as never);
    console.log('2. 繼續：', JSON.stringify({ 事件: r2.types, 回答: r2.text.slice(0, 40), 結束: r2.finish, 工具看到: seen2 }));

    // 3. 對話紀錄
    const msgs2 = (await B.memory.recall({ threadId: 'th-1', resourceId: 'p1' })).messages;
    console.log('3. 最後的對話紀錄：', msgs2.map((m) => m.role).join(','));
    const after = await B.agent.listSuspendedRuns({ threadId: 'th-1', resourceId: 'p1' });
    console.log('   繼續後還有暫停的：', after.runs.length);

    expect(sp).toBeTruthy();
    expect(runs.length).toBe(1);
    expect(seen2).toEqual([{ 繼續: { ok: true, draft: { name: '週報（改過）', time: '17:00' } } }]);
  } finally {
    await llm.close();
  }
});
