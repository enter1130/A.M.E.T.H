// 技術驗證 80 第 2 部分的 MCP 伺服器（stdio）：回傳一張真的大圖（data/noise-1600.png，5.5 MB）
// shot：一般工具（沒有 outputSchema）；structured：有 outputSchema、回 structuredContent＋圖（看 Mastra 原本的 toModelOutput）
import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';

const big = fs.readFileSync(path.join(import.meta.dirname, 'data', 'noise-1600.png')).toString('base64');
const server = new McpServer({ name: 'big', version: '1.0.0' });
server.registerTool('shot', { description: '螢幕截圖（測試用）', inputSchema: z.object({}) }, async () => ({
  content: [
    { type: 'text', text: '這是螢幕截圖' },
    { type: 'image', data: big, mimeType: 'image/png' },
  ],
}));
server.registerTool(
  'structured',
  {
    description: '有 outputSchema 的工具（測試用）',
    inputSchema: z.object({}),
    outputSchema: z.object({ width: z.number() }),
  },
  async () => ({
    structuredContent: { width: 3840 },
    content: [
      { type: 'text', text: '{"width":3840}' },
      { type: 'image', data: big, mimeType: 'image/png' },
    ],
  }),
);
await server.connect(new StdioServerTransport());
