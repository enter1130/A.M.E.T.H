// 技術驗證 17 用的假 MCP 伺服器（stdio）：Mastra 自己的 MCPServer，打開 Tasks（SEP-2663）
// slow_compare：模擬 rba 的比對，約 SLOW_MS 毫秒才做完；被取消時把「cancelled」寫進 LOG 檔，讓驗證程式看得到
// 環境變數：TASKS=off 不開 Tasks（模擬還沒支援的伺服器）；SLOW_MS 工作時間；LOG 記錄檔
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire(process.cwd() + '/package.json');
const load = (m) => import(pathToFileURL(req.resolve(m)).href);
const { MCPServer } = await load('@mastra/mcp');
const { createTool } = await load('@mastra/core/tools');
const { z } = await load('zod');

const SLOW_MS = Number(process.env.SLOW_MS ?? 6000);
const log = (s) => process.env.LOG && fs.appendFileSync(process.env.LOG, s + '\n');

const slow_compare = createTool({
  id: 'slow_compare',
  description: '比對工作規則和 RBA 條文（要比較久）',
  inputSchema: z.object({ n: z.number().describe('條文數') }),
  execute: async (input, ctx) => {
    const signal = ctx?.abortSignal ?? ctx?.signal;
    log('started');
    const t0 = Date.now();
    while (Date.now() - t0 < SLOW_MS) {
      if (signal?.aborted) {
        log('cancelled');
        throw new Error('cancelled');
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    log('done');
    return { text: `比對完成：${input.n} 條，3 條不符合，Excel 在 C:/rba/out.xlsx` };
  },
});

const server = new MCPServer({
  id: 'fake-rba',
  name: 'fake-rba',
  version: '1.0.0',
  tools: { slow_compare },
  ...(process.env.TASKS === 'off' ? {} : { tasks: { default: 'always' } }),
});
await server.startStdio();
