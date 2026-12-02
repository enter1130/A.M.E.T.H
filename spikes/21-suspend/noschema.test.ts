// 技術驗證 21：工具沒有宣告 suspendSchema / resumeSchema 時，suspend 和接回時的 resumeData 還能不能用
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { createTool } from '@mastra/core/tools';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { expect, it } from 'vitest';
import { z } from 'zod';
import { startFakeLlm } from '../../packages/shared/src/node/fake-llm.js';

it('沒有 schema 也能暫停、接回', { timeout: 60_000 }, async () => {
  const llm = await startFakeLlm({ key: 'k', models: ['fake-model'] });
  try {
    const db = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spike21n-')), 'a.db');
    const storage = new LibSQLStore({ id: 'n', url: 'file:' + db.replace(/\\/g, '/') });
    const memory = new Memory({ storage, options: { generateTitle: false } });
    const seen: unknown[] = [];
    const tool = createTool({
      id: 'toolA',
      description: 'a',
      inputSchema: z.object({ x: z.string() }),
      execute: async (input, ctx) => {
        const a = ctx?.agent;
        if (!a?.resumeData) {
          await a?.suspend({ ask: 'x' });
          return { paused: true };
        }
        seen.push(a.resumeData);
        return { done: input.x };
      },
    });
    const agent = new Agent({ id: 'a', name: 'a', instructions: 'x', model: { id: 'custom/fake-model', url: llm.url, apiKey: 'k' } as never, memory });
    agent.__setLogger(noopLogger);
    const A = new Mastra({ agents: { a: agent }, storage, logger: noopLogger }).getAgent('a');
    const mem = { thread: 't', resource: 'r' };
    let tc = '';
    const s1 = await A.stream(`TOOLCALLS ${JSON.stringify([{ name: 'toolA', args: { x: '1' } }])}`, { runId: 'r1', memory: mem, toolsets: { t: { toolA: tool } }, maxSteps: 4 } as never);
    for await (const c of (s1 as never as { fullStream: AsyncIterable<{ type: string; payload?: { toolCallId?: string } }> }).fullStream) if (c.type === 'tool-call-suspended') tc = String(c.payload?.toolCallId);
    const s2 = await A.resumeStream({ decision: 'allow', content: { a: 1 } }, { runId: 'r1', toolCallId: tc, memory: mem, toolsets: { t: { toolA: tool } }, maxSteps: 4 } as never);
    const types: string[] = [];
    for await (const c of (s2 as never as { fullStream: AsyncIterable<{ type: string }> }).fullStream) types.push(c.type);
    console.log('沒有 schema：', JSON.stringify({ 暫停: !!tc, 接回事件: [...new Set(types)], 工具拿到: seen }));
    expect(seen).toEqual([{ decision: 'allow', content: { a: 1 } }]);
  } finally {
    await llm.close();
  }
});
