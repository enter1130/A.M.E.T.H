// 測試用的 MCP 伺服器（stdio）：Mastra 自己的 MCPServer，打開 Tasks（SEP-2663，09 §15、spikes/17）
// slow_compare 約 SLOW_MS 毫秒才做完（模擬長時間工作；說明刻意跟 RBA 無關，2026-11-30 模型被「比對 RBA」的說明誤導去找檔案）
import { MCPServer } from '@mastra/mcp';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

const SLOW_MS = Number(process.env.SLOW_MS ?? 1500);

const slow_compare = createTool({
  id: 'slow_compare',
  description: '測試用的長時間工作：等一段時間後回報完成（不會讀寫任何檔案，跟其他工具無關）',
  inputSchema: z.object({ n: z.number().describe('要處理幾筆（隨便填，只會出現在結果裡）') }),
  execute: async (input, ctx) => {
    const signal = (ctx as { abortSignal?: AbortSignal } | undefined)?.abortSignal;
    const t0 = Date.now();
    while (Date.now() - t0 < SLOW_MS) {
      if (signal?.aborted) throw new Error('cancelled');
      await new Promise((r) => setTimeout(r, 50));
    }
    return { text: `測試工作完成：處理了 ${input.n} 筆` };
  },
});

const server = new MCPServer({
  id: 'fake-long-task',
  name: 'fake-long-task',
  version: '1.0.0',
  tools: { slow_compare },
  tasks: { default: 'always' },
});
await server.startStdio();
