// 測試用的 MCP 伺服器（stdio）：Mastra 自己的 MCPServer、打開 Tasks（SEP-2663），工具做到一半要使用者填資料
// （Mastra 的工具 suspend → 工作變成 input_required，帶一個表單）。
// 每次「新開始」的執行（不是接著回答的）在 COUNT_FILE 記一行 start、做完記 done：測「接回時有沒有多開一個工作」
import fs from 'node:fs';
import { MCPServer } from '@mastra/mcp';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';

const COUNT_FILE = process.env.COUNT_FILE ?? '';
const note = (s: string) => COUNT_FILE && fs.appendFileSync(COUNT_FILE, `${s}\n`);

const approve_job = createTool({
  id: 'approve_job',
  description: '測試用：開始一個工作，做到一半要使用者確認',
  inputSchema: z.object({ n: z.number() }),
  resumeSchema: z.object({ ok: z.boolean().describe('要不要繼續') }),
  execute: async (input, ctx) => {
    const c = ctx as { resumeData?: { ok?: boolean }; suspend?: (p: unknown) => Promise<void> } | undefined;
    if (!c?.resumeData) {
      note('start');
      await c?.suspend?.({ message: `Continue job ${input.n}?` });
      return undefined;
    }
    if (c.resumeData.ok !== true) return { text: '使用者沒有同意，工作取消' };
    note('done');
    return { text: `工作 ${input.n} 完成` };
  },
});

const server = new MCPServer({
  id: 'fake-elicit-tasks',
  name: 'fake-elicit-tasks',
  version: '1.0.0',
  tools: { approve_job },
  tasks: { default: 'always' },
});
await server.startStdio();
