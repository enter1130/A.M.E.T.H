// 技術驗證 29 前置：不接模型，直接看 playwright 拿到樹裡的路徑（/Downloads/...）會存到哪、回什麼
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MCPClient } from '@mastra/mcp';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike29-'));
const cwd = path.join(root, 'tmp', 'mcp', 'playwright');
fs.mkdirSync(cwd, { recursive: true });
const mcp = new MCPClient({
  id: 'spike29probe',
  servers: { playwright: { command: 'npx', args: ['@playwright/mcp@latest', '--headless'], cwd, logger: () => {} } },
  timeout: 120_000,
});
const t = await mcp.listTools();
await t.playwright_browser_navigate.execute({ url: 'data:text/html,<h1>hi</h1>' }, {});
for (const filename of ['/Downloads/測試資料夾/weather.png', 'Downloads/測試資料夾/weather.png', undefined]) {
  let r;
  try { r = await t.playwright_browser_take_screenshot.execute(filename ? { filename, type: 'png', scale: 'css' } : { type: 'png', scale: 'css' }, {}); } catch (e) { r = { thrown: e.message }; }
  console.log('--- filename =', filename);
  console.log(JSON.stringify(r, (k, v) => (k === 'data' ? '<圖>' : v), 1).slice(0, 1500));
}
await mcp.disconnect();
const list = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(path.join(d, e.name)).map((x) => `${e.name}/${x}`) : [e.name]));
console.log('--- cwd 裡的檔案：', list(cwd));
console.log('--- C:/Downloads 存在？', fs.existsSync('C:/Downloads'));
fs.rmSync(root, { recursive: true, force: true });
