// 技術驗證 49 的子程序：開始一個回答，收到 N 個字（或工具執行中）時直接結束程序，模擬 App 被關掉
// 用法：node child.mjs <假模型網址> <資料庫檔> <模式：text | tool | done | suspend | step>
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { createTool } from '@mastra/core/tools';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { z } from 'zod';

const [url, db, mode0] = process.argv.slice(2);
// 模式後面加 -per：開 savePerStep（每一步做完就存）
const mode = mode0.replace('-per', '');
const perStep = mode0.endsWith('-per');
const storage = new LibSQLStore({ id: 's49', url: 'file:' + db });
const memory = new Memory({ storage, options: { generateTitle: false } });
/** 工具執行中就結束程序 */
const slow = createTool({
  id: 'slow',
  description: 'slow',
  inputSchema: z.object({}),
  execute: async () => {
    console.log('KILL in tool');
    process.exit(1);
  },
});
const hold = createTool({
  id: 'hold',
  description: 'hold',
  inputSchema: z.object({}),
  execute: async (_i, ctx) => {
    if (ctx.agent.resumeData === undefined) {
      await ctx.agent.suspend({ ask: 1 });
      return { paused: true };
    }
    return 'ok';
  },
});
const agent = new Agent({
  id: 'assistant',
  name: 'assistant',
  instructions: '測試',
  model: { id: 'custom/fake-model', url, apiKey: 'none' },
  memory,
  tools: { slow, hold, ping: createTool({ id: 'ping', description: 'ping', inputSchema: z.object({}), execute: async () => 'pong' }) },
});
agent.__setLogger(noopLogger);
const a = new Mastra({ agents: { assistant: agent }, storage, logger: noopLogger }).getAgent('assistant');

const text = {
  text: '慢 第一題',
  tool: 'TOOLCALLS [{"name":"slow","args":{}}]',
  done: '第一題',
  suspend: 'TOOLCALLS [{"name":"hold","args":{}}]',
  step: 'TOOLCALLS [{"name":"ping","args":{}},{"name":"slow","args":{}}]',
}[mode];
const s = await a.stream(text, { runId: `run-${mode0}`, savePerStep: perStep, memory: { thread: `t-${mode0}`, resource: 'r' } });
let n = 0;
for await (const c of s.fullStream) {
  if (mode === 'text' && c.type === 'text-delta' && ++n === 20) {
    console.log('KILL in text');
    process.exit(1);
  }
}
// done、suspend：正常結束；等一下讓資料寫完
await new Promise((r) => setTimeout(r, 500));
console.log('END ' + mode);
process.exit(0);
