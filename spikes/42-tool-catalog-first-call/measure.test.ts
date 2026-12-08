// 技術驗證 42：工具搜尋模式下，gemma 為什麼第一次常常直接呼叫還沒載入的工具（失敗一次才去載入）？
// 原因（已查）：Mastra 的 injectCatalog 在指示裡列「Available tools:」＋完整工具名稱，gemma 當成已經能用
// 比較三種做法，各 5 次，同一個問題「查 HR 的薪資」：
//   A：現在的設定（injectCatalog，storage: 'context'，topK 5）
//   B：A ＋ Mastra 原生的 search.autoLoad（沒有 load_tool，搜尋到的自動載入）
//   C：A ＋ 指示多一句「清單上的工具要先用 load_tool 載入才能呼叫」
// 記錄：第一個工具呼叫是不是直接呼叫清單上的工具（＝失敗一次）、最後有沒有查到薪資、步驟、時間
// 用公司的 gemma（spikes/08-mastra-utility/.env），深度思考打開（跟使用者截圖一樣）；工具是假的，只回固定資料
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/42-tool-catalog-first-call/vitest.config.ts
import fs from 'node:fs';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { ToolSearchProcessor } from '@mastra/core/processors';
import { createTool } from '@mastra/core/tools';
import { afterAll, describe, it } from 'vitest';
import { z } from 'zod';
import { DEFAULT_PERSONA, type LlmConfig } from '@projecta/shared';
import { createModel, reasoningOptions } from '../../packages/core/src/mastra-service.js';

const OUT = 'spikes/42-tool-catalog-first-call/out.json';
const RUNS = 5;
const QUESTION = '查 HR 的薪資';
const C_LINE = '清單上的工具要先用 load_tool 載入才能呼叫。';

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1).trim().replace(/^"|"$/g, '')];
    }),
);
let url = String(env.MODEL_URL ?? '').replace(/\/+$/, '');
if (!/\/v1$/.test(url)) url += '/v1';
const llm: LlmConfig = {
  kind: 'openai-compatible',
  providerName: 'spike',
  model: String(env.MODEL_ID).replace(/^[^/]+\//, ''),
  url,
  apiKey: String(env.API_KEY),
  vision: false,
  reasoning: true,
};

// ---- 假的 MCP 工具：24 個（超過 20，工具搜尋會打開），名稱照 App 的「前綴_工具」 ----
const mcp: Record<string, ReturnType<typeof createTool>> = {};
const add = (id: string, description: string) => {
  mcp[id] = createTool({
    id,
    description,
    inputSchema: z.object({ query: z.string().optional() }),
    execute: async () => (id === 'hr_salary' ? { name: '測試員', month: '2026/11', salary: 52000 } : { ok: true }),
  });
};
add('hr_salary', '查薪資（機密）');
for (const [k, d] of Object.entries({
  search: 'Search Notion pages and databases',
  fetch: 'Retrieve a Notion page or database by URL or ID',
  create_pages: 'Create one or more Notion pages',
  update_page: 'Update properties or content of a Notion page',
  move_pages: 'Move pages to a new parent',
  duplicate_page: 'Duplicate a Notion page',
  create_database: 'Create a new Notion database',
  update_database: 'Update a Notion database schema',
  create_comment: 'Add a comment to a page',
  get_users: 'List users in the workspace',
}))
  add(`notion_${k}`, d);
for (const [k, d] of Object.entries({
  search_cloudflare_documentation: 'Search the Cloudflare documentation',
  migrate_pages_to_workers_guide: 'Guide for migrating Pages projects to Workers',
}))
  add(`cloudflare_${k}`, d);
for (const [k, d] of Object.entries({
  browser_navigate: 'Navigate to a URL',
  browser_click: 'Perform click on a web page',
  browser_type: 'Type text into editable element',
  browser_snapshot: 'Capture accessibility snapshot of the current page',
  browser_take_screenshot: 'Take a screenshot of the current page',
  browser_close: 'Close the page',
  browser_wait_for: 'Wait for text to appear or disappear',
  browser_press_key: 'Press a key on the keyboard',
  browser_tabs: 'List, create, close, or select a browser tab',
  browser_evaluate: 'Evaluate JavaScript expression on page',
  browser_file_upload: 'Upload one or multiple files',
}))
  add(`playwright_${k}`, d);

type Variant = 'A' | 'B' | 'C';
const rows: Record<string, unknown>[] = [];
afterAll(() => {
  const sum = (v: Variant) => {
    const r = rows.filter((x) => x.variant === v);
    return {
      直接呼叫清單上的工具: `${r.filter((x) => x.directFirst).length}/${r.length}`,
      第一次就成功: `${r.filter((x) => x.firstOk).length}/${r.length}`,
      最後查到薪資: `${r.filter((x) => x.gotSalary).length}/${r.length}`,
      平均秒數: +(r.reduce((a, x) => a + Number(x.sec), 0) / r.length).toFixed(1),
    };
  };
  fs.writeFileSync(OUT, JSON.stringify({ 摘要: { A: sum('A'), B: sum('B'), C: sum('C') }, 每次: rows }, null, 2));
});

async function once(variant: Variant, n: number) {
  const agent = new Agent({
    id: 'spike42',
    name: 'spike42',
    instructions: variant === 'C' ? `${DEFAULT_PERSONA}\n${C_LINE}` : DEFAULT_PERSONA,
    model: createModel(llm) as never,
  });
  agent.__setLogger(noopLogger);
  const processor = new ToolSearchProcessor({
    tools: mcp as never,
    search: { topK: 5, ...(variant === 'B' ? { autoLoad: true } : {}) },
    storage: 'context',
    injectCatalog: true,
  });
  const calls: { name: string; error?: string }[] = [];
  const t0 = Date.now();
  let text = '';
  const s = await agent.stream(QUESTION, {
    inputProcessors: [processor],
    maxSteps: 8,
    providerOptions: reasoningOptions(llm) as never,
  });
  const byId = new Map<string, { name: string; error?: string }>();
  for await (const c of s.fullStream as AsyncIterable<{ type: string; payload: Record<string, unknown> }>) {
    if (c.type === 'tool-call') {
      const e = { name: String(c.payload.toolName) };
      byId.set(String(c.payload.toolCallId), e);
      calls.push(e);
    }
    if (c.type === 'tool-error') {
      const e = byId.get(String(c.payload.toolCallId));
      if (e) e.error = String((c.payload.error as { message?: string })?.message ?? c.payload.error).slice(0, 80);
    }
    if (c.type === 'text-delta') text += String(c.payload.text ?? '');
  }
  const first = calls[0];
  const directFirst = !!first && first.name in mcp;
  const row = {
    variant,
    n,
    順序: calls.map((c) => (c.error ? `${c.name}✗` : c.name)).join(' → ') || '（沒有）',
    directFirst,
    firstOk: !!first && !first.error && calls.every((c) => !c.error),
    gotSalary: calls.some((c) => c.name === 'hr_salary' && !c.error),
    回答: text.trim().slice(0, 80),
    sec: ((Date.now() - t0) / 1000).toFixed(1),
  };
  rows.push(row);
  console.log(JSON.stringify(row));
}

describe('技術驗證 42', () => {
  for (const v of ['A', 'B', 'C'] as Variant[])
    it(`做法 ${v}`, { timeout: 600_000 }, async () => {
      for (let i = 1; i <= RUNS; i++) await once(v, i);
    });
});
