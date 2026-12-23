// 測試用的 MCP 伺服器（stdio）：只給技術驗證和 --selftest 用
// 建置成 out/main/fake-mcp.js，用 Electron 的 Node 模式（ELECTRON_RUN_AS_NODE=1）啟動，不需要另外裝 Node
import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { z } from 'zod';

const server = new McpServer({ name: 'fake-mcp', version: '1.0.0' });

server.registerTool(
  'echo',
  { description: '把收到的文字原樣回傳', inputSchema: z.object({ text: z.string().meta({ title: '文字' }) }) },
  async ({ text }) => ({
    content: [{ type: 'text', text: `echo: ${text}` }],
  }),
);
server.registerTool(
  'add',
  { description: '兩個數字相加', inputSchema: z.object({ a: z.number(), b: z.number() }) },
  async ({ a, b }) => ({
    content: [{ type: 'text', text: String(a + b) }],
  }),
);

// 慢工具：測試按停止時會不會通知伺服器取消（5 秒，取消就提早結束）
server.registerTool(
  'slow',
  { description: '等 5 秒才回覆（測試用）', inputSchema: z.object({}) },
  async (_args, extra) => {
    await new Promise<void>((r) => {
      const t = setTimeout(r, 5000);
      extra.mcpReq.signal.addEventListener('abort', () => (clearTimeout(t), r()), { once: true });
    });
    return { content: [{ type: 'text', text: extra.mcpReq.signal.aborted ? 'cancelled' : 'done' }] };
  },
);

// 像 windows-mcp 的 Snapshot：一大段文字＋一張截圖（2026-11-27，整包塞進請求讓伺服器回 400）
// 只有 FAKE_SNAPSHOT=1 時才有，其他測試看到的工具數不變
if (process.env.FAKE_SNAPSHOT === '1')
  server.registerTool('snapshot', { description: '讀取畫面（測試用）', inputSchema: z.object({}) }, async () => ({
    content: [
      { type: 'text', text: 'UI'.repeat(15_000) },
      // 很大的圖片：一張真的 1×1 PNG（畫面解得開），後面補 0 湊到約 900 KB（base64 是一長串 A，用來檢查沒有原樣送出去）
      {
        type: 'image',
        data: Buffer.concat([
          Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
            'base64',
          ),
          Buffer.alloc(675_000),
        ]).toString('base64'),
        mimeType: 'image/png',
      },
    ],
  }));

// 超過 5 MB 的截圖（技術驗證 80：先縮小再給模型看）：一張真的 1×1 PNG 補 0 到約 5.5 MB（base64 約 7.3 MB，在 stdio 一則 10 MB 的上限內）
if (process.env.FAKE_SNAPSHOT === '1')
  server.registerTool('bigshot', { description: '很大的截圖（測試用）', inputSchema: z.object({}) }, async () => ({
    content: [
      { type: 'text', text: '很大的截圖' },
      {
        type: 'image',
        data: Buffer.concat([
          Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
            'base64',
          ),
          Buffer.alloc(5_500_000),
        ]).toString('base64'),
        mimeType: 'image/png',
      },
    ],
  }));

// 工作資料夾、多行的錯誤（像 playwright：第一行「### Error」，原因在下一行，2026-12-04）
// 只有 FAKE_EXTRA=1 時才有
if (process.env.FAKE_EXTRA === '1') {
  server.registerTool('cwd', { description: '回傳工作資料夾（測試用）', inputSchema: z.object({}) }, async () => ({
    content: [{ type: 'text', text: process.cwd() }],
  }));
  // 像 playwright 的截圖：檔名當成工作資料夾裡的相對路徑存起來（技術驗證 29）
  server.registerTool(
    'save',
    { description: '把檔案存進工作資料夾（測試用）', inputSchema: z.object({ filename: z.string() }) },
    async ({ filename }) => {
      fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
      fs.writeFileSync(filename, 'x');
      return { content: [{ type: 'text', text: `存好了：${filename}` }] };
    },
  );
  server.registerTool('fail', { description: '回傳多行的錯誤（測試用）', inputSchema: z.object({}) }, async () => ({
    content: [{ type: 'text', text: '### Error\n找不到檔案 ./a.png' }],
    isError: true,
  }));
}

// 跟內建檔案工具重複的名稱（像官方檔案 MCP 的 write_file，UI-24）：只有 FAKE_FILE_TOOL=1 時才有
if (process.env.FAKE_FILE_TOOL === '1')
  server.registerTool('write_file', { description: '寫檔（測試用）', inputSchema: z.object({}) }, async () => ({
    content: [{ type: 'text', text: '存好了' }],
  }));

// 這個程式的 PID：測 App 結束、助理重新啟動時本機程式有沒有一起關掉。只有 FAKE_PIDFILE 時才寫
if (process.env.FAKE_PIDFILE) fs.writeFileSync(process.env.FAKE_PIDFILE, String(process.pid));
// 連線斷了也不自己結束（有計時器、開著瀏覽器的程式會這樣）。只有 FAKE_STAY=1 時才有
if (process.env.FAKE_STAY === '1') setInterval(() => {}, 1_000);

await server.connect(new StdioServerTransport());
