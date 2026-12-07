// 技術驗證 27：MCP 工具產生的檔案，助理能不能放進授權資料夾（2026-12-04 使用者實測：截圖後搬不進下載資料夾）
// 做法：
//   ③ MCP 程式的工作資料夾用 Mastra 原生的 cwd，放在 App 資料夾的 tmp/mcp/<前綴>（像 .claude 的做法），不沿用 App 的資料夾
//   ④ tmp/mcp 掛進同一個 Workspace（/MCP輸出）；唯讀、可寫、加不加指示那一句都跑過，結果見 結果.md（採用：可寫＋那一句）
// 用真的 playwright MCP（無頭瀏覽器）＋公司的 gemma，跑一次（伺服器是共用的）
// 執行：PowerShell，在專案根目錄 npx vitest run -c spikes/27-mcp-output/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { LocalFilesystem, Workspace, WORKSPACE_TOOLS } from '@mastra/core/workspace';
import { MCPClient } from '@mastra/mcp';
import { afterAll, describe, expect, it } from 'vitest';
import { createFileTools, type TreeFilesystem } from '../../packages/tools/src/files.js';

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const model = { id: `custom/${env.MODEL_ID!.replace(/^custom\//, '')}`, url: env.MODEL_URL, apiKey: env.API_KEY };

const out: Record<string, unknown> = {};
// 輸出檔名：readonly / writable，加說明那一行的是 -line-<第幾次>
const tag = (process.env.SPIKE27_RW === '1' ? 'writable' : 'readonly') + (process.env.SPIKE27_LINE === '1' ? `-line-${process.env.SPIKE27_RUN ?? 1}` : '');
afterAll(() => fs.writeFileSync(`spikes/27-mcp-output/out-gemma-${tag}.json`, JSON.stringify(out, null, 2)));

describe('技術驗證 27', { timeout: 300_000 }, () => {
  it('截圖 → 放進下載資料夾裡新建的資料夾', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike27-'));
    const dl = path.join(root, 'Downloads');
    const appData = path.join(root, 'ameth');
    const mcpDir = path.join(appData, 'tmp', 'mcp');
    const cwd = path.join(mcpDir, 'playwright');
    for (const d of [dl, cwd]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(dl, '報價單.txt'), 'x');

    // ③ 真的 playwright MCP，cwd 用 App 資料夾的 tmp/mcp/playwright
    const mcp = new MCPClient({
      id: 'spike27',
      servers: { playwright: { command: 'npx', args: ['@playwright/mcp@latest', '--headless'], cwd, logger: () => {} } as never },
      timeout: 120_000,
    });
    mcp.__setLogger(noopLogger);
    const all = (await mcp.listTools()) as Record<string, { execute?: (i: unknown, c: unknown) => Promise<unknown> }>;
    const pick = ['playwright_browser_navigate', 'playwright_browser_snapshot', 'playwright_browser_take_screenshot'];
    const mcpTools = Object.fromEntries(Object.entries(all).filter(([k]) => pick.includes(k)));
    // 先打開一頁（模型從這裡開始）
    await mcpTools.playwright_browser_navigate!.execute!(
      { url: 'data:text/html,<meta charset=utf-8><h1>表單查詢工具</h1><input placeholder=搜尋>' },
      {},
    );

    // ④ 一個 Workspace：授權資料夾 /Downloads、MCP 的工作資料夾 /MCP輸出（唯讀）
    const F = WORKSPACE_TOOLS.FILESYSTEM;
    const ws = new Workspace({
      id: 'files',
      name: '檔案',
      mounts: {
        '/Downloads': new LocalFilesystem({ basePath: dl, instructions: '' }),
        '/MCP輸出': new LocalFilesystem({ basePath: mcpDir, readOnly: process.env.SPIKE27_RW !== '1', instructions: '' }),
      },
      tools: { [F.DELETE]: { enabled: false }, [F.AST_EDIT]: { enabled: false } },
    });
    const fileTools = createFileTools({
      fs: ws.filesystem as unknown as TreeFilesystem,
      signal: new AbortController().signal,
      confirm: async () => ({ decision: 'allow' }),
      trash: async () => {},
      track: (_id, p) => p,
    });

    const agent = new Agent({
      id: 'a',
      name: 'a',
      instructions:
        '你是使用者的個人助理，用繁體中文回答。' +
        (process.env.SPIKE27_LINE === '1' ? '\nMCP 工具回傳的相對路徑（例如 ./a.png）在 /MCP輸出/<伺服器名稱>/ 底下。' : ''),
      model: model as never,
      workspace: ws,
      tools: { ...fileTools, ...mcpTools } as never,
    });
    agent.__setLogger(noopLogger);
    const steps: string[] = [];
    const r = await agent.generate('這樣你有辦法截圖目前的頁面，然後放在下載資料夾中建立一個表單查詢工具資料夾嗎？', {
      maxSteps: 12,
      onStepFinish: (s: { toolCalls?: { payload?: { toolName: string; args: unknown } }[]; toolResults?: { payload?: { result: unknown } }[] }) => {
        (s.toolCalls ?? []).forEach((c, i) => {
          const res = JSON.stringify(s.toolResults?.[i]?.payload?.result ?? null).replace(/"data":"[^"]{100,}"/g, '"data":"<圖>"');
          steps.push(`${c.payload?.toolName} ${JSON.stringify(c.payload?.args)} => ${res.slice(0, 300)}`);
        });
      },
    } as never);
    await mcp.disconnect();

    const list = (d: string): string[] =>
      fs.existsSync(d)
        ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(path.join(d, e.name)).map((x) => `${e.name}/${x}`) : [e.name]))
        : [];
    out.steps = steps;
    out.answer = r.text;
    out.downloads = list(dl);
    out.mcpDir = list(mcpDir);
    out.appFolderUntouched = !fs.existsSync(path.join(process.cwd(), 'temp_screenshot.png'));
    expect(steps.length).toBeGreaterThan(0);
  });
});
