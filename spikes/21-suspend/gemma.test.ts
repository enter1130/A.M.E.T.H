// 技術驗證 21 第 2 段 F（09 §21 決定 ⑥）：公司的 gemma 接回之後會不會接著講完、會不會重複呼叫同一個工具。
// 伺服器是共用的：只跑兩次（允許一次、拒絕一次），每次兩個請求。
// 執行：在專案根目錄 GEMMA=1 npx vitest run --config spikes/21-suspend/vitest.config.ts spikes/21-suspend/gemma.test.ts
// 模型設定從 spikes/08-mastra-utility/.env 讀（不印出來）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';

const env = Object.fromEntries(
  fs
    .readFileSync(path.resolve('spikes/08-mastra-utility/.env'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
);

function build() {
  const db = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spike21g-')), 'a.db');
  const storage = new LibSQLStore({ id: 'spike21g', url: 'file:' + db.replace(/\\/g, '/') });
  const memory = new Memory({ storage, options: { generateTitle: false } });
  const agent = new Agent({
    id: 'assistant',
    name: 'assistant',
    instructions: '你是使用者的個人助理。用繁體中文（台灣用語）回答。回答簡潔、有條理。',
    model: { id: env.MODEL_ID, url: env.MODEL_URL, apiKey: env.API_KEY } as never,
    memory,
  });
  const mastra = new Mastra({ agents: { assistant: agent }, storage });
  return { agent: mastra.getAgent('assistant'), memory };
}

const calls: unknown[] = [];
const createFolder = createTool({
  id: 'createFolder',
  description: '在使用者的電腦建立資料夾（要使用者確認）',
  inputSchema: z.object({ path: z.string().describe('資料夾路徑') }),
  suspendSchema: z.object({ ask: z.string() }),
  resumeSchema: z.object({ decision: z.enum(['allow', 'deny']) }),
  execute: async (input, ctx) => {
    const a = ctx?.agent;
    calls.push({ path: input.path, resumed: !!a?.resumeData });
    if (!a?.resumeData) {
      await a?.suspend({ ask: `建立資料夾 ${input.path}` });
      return { suspended: true };
    }
    return a.resumeData.decision === 'allow' ? { created: input.path } : '使用者拒絕了這個操作';
  },
});

const drain = async (s: { fullStream: AsyncIterable<{ type: string; payload?: unknown }> }) => {
  let suspended: { toolCallId?: string } | null = null;
  let text = '';
  const tools: string[] = [];
  for await (const c of s.fullStream) {
    const p = c.payload as Record<string, unknown> | undefined;
    if (c.type === 'tool-call-suspended') suspended = p as never;
    if (c.type === 'tool-call') tools.push(String(p?.toolName));
    if (c.type === 'text-delta') text += String(p?.text ?? '');
  }
  return { suspended, text, tools };
};

describe.skipIf(!process.env.GEMMA)('技術驗證 21 第 2 段 F：gemma', () => {
  for (const decision of ['allow', 'deny'] as const) {
    it(`接回（${decision}）後接著講完、不重複呼叫`, { timeout: 180_000 }, async () => {
      calls.length = 0;
      const A = build();
      const mem = { thread: `th-${decision}`, resource: 'p1' };
      const base = { memory: mem, toolsets: { t: { createFolder } }, maxSteps: 4, toolCallConcurrency: 1 };
      const s1 = await A.agent.stream('幫我在 D:/work 底下建立一個叫「週報」的資料夾', { runId: `run-${decision}`, ...base } as never);
      const r1 = await drain(s1 as never);
      const s2 = await A.agent.resumeStream({ decision }, { runId: `run-${decision}`, toolCallId: r1.suspended?.toolCallId, ...base } as never);
      const r2 = await drain(s2 as never);
      console.log(`F（${decision}）：`, JSON.stringify({ 第一段工具: r1.tools, 有暫停: !!r1.suspended, 工具執行: calls, 接回後又呼叫: r2.tools, 回答: r2.text.slice(0, 120) }));
      expect(r1.suspended).toBeTruthy();
      expect(r2.text.length).toBeGreaterThan(0);
    });
  }
});
