// 技術驗證 113：同一個本機 MCP 伺服器在兩個個人檔案都啟用（各跑一個程式），會不會互相卡住（playwright 的瀏覽器設定檔）
// 走 App 的 McpManager：兩個個人檔案同一份設定，同時打開網頁，再各自看自己的頁面。不呼叫 LLM；網頁是本機的，不上網。
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/113-same-mcp-two-profiles/vitest.config.ts（SAME_CWD=1：不給各自的工作資料夾，當對照）
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { it } from 'vitest';
import type { McpStatus } from '@projecta/shared';
import { McpManager } from '../../packages/core/src/mcp.js';

const SAME = process.env.SAME_CWD === '1';
const DIR = 'spikes/113-same-mcp-two-profiles';
type Exec = { execute: (i: unknown, c: unknown) => Promise<unknown> };

it('兩個個人檔案同時用 playwright', async () => {
  const out: Record<string, unknown> = {};
  const web = http.createServer((q, r) => {
    // 有沒有帶到別人的 cookie：看得出瀏覽器設定檔是不是同一份
    r.setHeader('content-type', 'text/html; charset=utf-8');
    if (q.url?.startsWith('/set')) r.setHeader('set-cookie', `who=${q.url.split('?')[1]}; Max-Age=600`);
    r.end(`<title>${q.url}</title><h1>cookie: ${q.headers.cookie ?? '沒有'}</h1>`);
  });
  await new Promise<void>((ok) => web.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${(web.address() as { port: number }).port}`;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike113-'));
  const st: McpStatus[] = [];
  const mgr = new McpManager((s) => st.push(s));
  if (!SAME) mgr.workDir = root;
  mgr.configure([
    {
      id: 'pw',
      name: 'playwright',
      prefix: 'playwright',
      type: 'local',
      command: 'npx',
      args: ['-y', '@playwright/mcp@latest', '--headless'],
      permissions: {},
      profiles: { a: {}, b: {} },
    } as never,
  ]);
  const last = (p: string) => st.filter((s) => s.profileId === p).at(-1);
  const end = Date.now() + 90_000;
  while (Date.now() < end && !['a', 'b'].every((p) => ['connected', 'error'].includes(last(p)?.state ?? '')))
    await new Promise((r) => setTimeout(r, 200));
  out.連線 = ['a', 'b'].map((p) => [p, last(p)?.state, last(p)?.toolCount, last(p)?.error]);
  try {
    const env = { signal: new AbortController().signal, track: (_: string, x: unknown) => x };
    const tools = Object.fromEntries(
      await Promise.all(['a', 'b'].map(async (p) => [p, await mgr.toolsFor(['pw'], env as never, p)] as const)),
    ) as Record<string, Record<string, Exec>>;
    const run = (p: string, tool: string, input: unknown) =>
      tools[p]![`playwright_${tool}`]!.execute(input, { agent: { toolCallId: `${p}-${tool}` } }).then(
        (r) => JSON.stringify(r).slice(0, 700),
        (e: Error) => `失敗：${e.message.slice(0, 700)}`,
      );
    out.同時打開 = await Promise.all(['a', 'b'].map((p) => run(p, 'browser_navigate', { url: `${base}/set?${p}` })));
    out.再各自打開 = await Promise.all(['a', 'b'].map((p) => run(p, 'browser_navigate', { url: `${base}/look-${p}` })));
    out.看自己的頁面 = await Promise.all(['a', 'b'].map((p) => run(p, 'browser_snapshot', {})));
    out.關掉 = await Promise.all(['a', 'b'].map((p) => run(p, 'browser_close', {})));
  } finally {
    await mgr.closeAll();
    web.close();
    fs.writeFileSync(`${DIR}/out${SAME ? '-same' : ''}.json`, JSON.stringify(out, null, 2));
  }
});
