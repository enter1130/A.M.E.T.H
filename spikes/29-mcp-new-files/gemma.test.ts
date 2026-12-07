// 技術驗證 29：MCP 工具存的檔案，在工具結果後面標出實際位置（2026-12-07）
// 起因：使用者請助理截圖存進下載資料夾，第一次助理說好了、其實沒有，要講第二次才搬好（09 待討論）。
//   模型給 playwright 的檔名是 Downloads/測試資料夾/weather.png，playwright 存進自己的工作資料夾
//   tmp/mcp/playwright/Downloads/測試資料夾/，回「Screenshot (Downloads\測試資料夾\weather.png)」，模型就以為存進了下載資料夾。
// 做法：包 MCP 工具的那一層，執行前後比對這個伺服器的工作資料夾，有新檔案就在結果後面加一行「檔案實際位置：/MCP輸出/…」；
//   拿掉現在指示裡那一句（MCP 工具回傳的相對路徑在 /MCP輸出/<伺服器名稱>/ 底下）
// 條件：SPIKE29_FIX=1 用新做法；沒設是現在的做法（有那一句、沒有標位置），用來先重現問題。SPIKE29_RUN 第幾次
// 用真的 playwright MCP（無頭瀏覽器）＋公司的 gemma，跑最少次（伺服器是共用的）
// 執行：PowerShell，在專案根目錄 npx vitest run -c spikes/29-mcp-new-files/vitest.config.ts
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
const FIX = process.env.SPIKE29_FIX === '1';
const MCP_MOUNT = '/MCP輸出';

const out: Record<string, unknown> = {};
const tag = `${FIX ? 'fix' : 'now'}-${process.env.SPIKE29_RUN ?? 1}`;
afterAll(() => fs.writeFileSync(`spikes/29-mcp-new-files/out-gemma-${tag}.json`, JSON.stringify(out, null, 2)));

/** 資料夾裡每個檔案（含點開頭的）的修改時間和大小 */
function snapshot(dir: string): Map<string, string> {
  const m = new Map<string, string>();
  const walk = (d: string, rel: string) => {
    let entries: fs.Dirent[] = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(d, e.name), r);
      else
        try {
          const s = fs.statSync(path.join(d, e.name));
          m.set(r, `${s.mtimeMs}:${s.size}`);
        } catch {
          /* 剛被刪掉 */
        }
    }
  };
  walk(dir, '');
  return m;
}

type Tool = { execute?: (i: unknown, c: unknown) => Promise<unknown> };
/** 新做法：執行前後比對工作資料夾，新增或改過的檔案用樹裡的路徑標在結果後面 */
function withNewFiles(tool: Tool, workDir: string, serverName: string): Tool {
  return {
    ...tool,
    execute: async (input, ctx) => {
      const before = snapshot(workDir);
      const r = (await tool.execute!(input, ctx)) as { content?: unknown[] } | undefined;
      const changed = [...snapshot(workDir)].filter(([k, v]) => before.get(k) !== v).map(([k]) => `${MCP_MOUNT}/${serverName}/${k}`);
      if (!changed.length || !Array.isArray(r?.content)) return r;
      const shown = changed.slice(0, 5).join('、') + (changed.length > 5 ? ` 等 ${changed.length} 個` : '');
      return { ...r, content: [...r.content, { type: 'text', text: `檔案實際位置：${shown}` }] };
    },
  };
}

describe('技術驗證 29', { timeout: 300_000 }, () => {
  it('截圖 → 存進下載資料夾裡的測試資料夾', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike29-'));
    const dl = path.join(root, 'Downloads');
    const mcpDir = path.join(root, 'ameth', 'tmp', 'mcp');
    const cwd = path.join(mcpDir, 'playwright');
    for (const d of [path.join(dl, '測試資料夾'), cwd]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(dl, '報價單.txt'), 'x');

    const mcp = new MCPClient({
      id: 'spike29',
      servers: { playwright: { command: 'npx', args: ['@playwright/mcp@latest', '--headless'], cwd, logger: () => {} } as never },
      timeout: 120_000,
    });
    mcp.__setLogger(noopLogger);
    const all = (await mcp.listTools()) as Record<string, Tool>;
    const pick = ['playwright_browser_navigate', 'playwright_browser_snapshot', 'playwright_browser_take_screenshot'];
    const mcpTools = Object.fromEntries(
      Object.entries(all)
        .filter(([k]) => pick.includes(k))
        .map(([k, t]) => [k, FIX ? withNewFiles(t, cwd, 'playwright') : t]),
    );
    await all.playwright_browser_navigate!.execute!({ url: 'data:text/html,<meta charset=utf-8><h1>今日天氣</h1><p>台北 23°C 多雲</p>' }, {});

    // 跟 App 一樣：授權資料夾＋可寫的 /MCP輸出
    const F = WORKSPACE_TOOLS.FILESYSTEM;
    const ws = new Workspace({
      id: 'files',
      name: '檔案',
      mounts: {
        '/Downloads': new LocalFilesystem({ basePath: dl, instructions: '' }),
        [MCP_MOUNT]: new LocalFilesystem({ basePath: mcpDir, instructions: '' }),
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
      instructions: '你是使用者的個人助理，用繁體中文回答。' + (FIX ? '' : `\nMCP 工具回傳的相對路徑（例如 ./a.png）在 ${MCP_MOUNT}/<伺服器名稱>/ 底下。`),
      model: model as never,
      workspace: ws,
      tools: { ...fileTools, ...mcpTools } as never,
    });
    agent.__setLogger(noopLogger);
    const steps: string[] = [];
    const r = await agent.generate('幫我把目前的頁面截圖，存到下載資料夾裡的「測試資料夾」，檔名叫 weather.png', {
      maxSteps: 12,
      onStepFinish: (s: { toolCalls?: { payload?: { toolName: string; args: unknown } }[]; toolResults?: { payload?: { result: unknown } }[] }) => {
        (s.toolCalls ?? []).forEach((c, i) => {
          const res = JSON.stringify(s.toolResults?.[i]?.payload?.result ?? null).replace(/"data":"[^"]{100,}"/g, '"data":"<圖>"');
          steps.push(`${c.payload?.toolName} ${JSON.stringify(c.payload?.args)} => ${res.slice(0, 400)}`);
        });
      },
    } as never);
    await mcp.disconnect();

    const list = (d: string): string[] =>
      fs.existsSync(d)
        ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? list(path.join(d, e.name)).map((x) => `${e.name}/${x}`) : [e.name]))
        : [];
    out.condition = FIX ? '新做法：標實際位置、沒有那一句' : '現在：有那一句、沒有標位置';
    out.steps = steps;
    out.answer = r.text;
    out.downloads = list(dl);
    out.mcpDir = list(mcpDir);
    out.done = fs.existsSync(path.join(dl, '測試資料夾', 'weather.png'));
    fs.rmSync(root, { recursive: true, force: true });
    expect(steps.length).toBeGreaterThan(0);
  });
});
