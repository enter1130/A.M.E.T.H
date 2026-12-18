// 技術驗證 106：一個 MCP 工具回「至少要帶一個查詢條件」之後，模型會不會換同一台的另一個工具又不帶條件
// （使用者 2026-12-18 實際遇到：summarize_amounts 失敗後，又照 get_order_items 說明裡的「或帶 page_size」只帶 page_size，又失敗）
// 假 od-mcp（fake-od.ts）：工具說明在執行時從使用者的 mcp.json 讀，錯誤照真的伺服器。三種情況：
//   A 照原本；B get_order_items 的說明改成跟伺服器一樣；C 說明照原本，錯誤後面多一句「同一台伺服器的其他工具可能也有一樣的限制」
// App 的流程（MastraService＋ChatQueue、McpManager、權限照使用者的「詢問」、確認卡一律按允許）、gemma、深度思考開；每次開新對話。
// 執行：PowerShell，專案根目錄
//   $env:OD_DESC='<測試B 的 mcp.json>'; $env:VARIANTS='A,B,C'; $env:RUNS='5'; npx.cmd vitest run -c spikes/106-mcp-error-other-tool/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';

const DIR = 'spikes/106-mcp-error-other-tool';
const DATA = path.join(DIR, 'data');
const RUNS = Number(process.env.RUNS ?? 5);
const VARIANTS = String(process.env.VARIANTS ?? 'A,B,C').split(',');
const PROFILE = 'p';
const Q = '福成實業有限的採購明細';
const FILTERS = ['project_no', 'device_project_no', 'vendor_code', 'order_no', 'ordered_at_from', 'ordered_at_to', 'inspected_at_from', 'inspected_at_to', 'delivery_due_at_from', 'delivery_due_at_to'];
const NEEDS_FILTER = /get_order_items|summarize_amounts|get_shortages|get_arrival_rates/;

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
const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: String(env.MODEL_ID).replace(/^[^/]+\//, ''),
  url,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike106-'));
const rows: Record<string, unknown>[] = [];
let mgr: McpManager | undefined;
afterAll(async () => {
  await mgr?.closeAll();
});

async function connect(variant: string) {
  await mgr?.closeAll();
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = path.join(root, 'tmp', 'mcp');
  mgr.configure([
    {
      id: 'od',
      name: 'od-mcp',
      prefix: 'od_mcp',
      type: 'local',
      command: process.execPath,
      args: [path.resolve(DIR, 'fake-od.ts')],
      env: { OD_DESC: String(process.env.OD_DESC), VARIANT: variant },
      permissions: {},
      profiles: { [PROFILE]: {} },
    } as McpServerConfig,
  ]);
  const tools = await mgr.toolsFor(['od'], { signal: new AbortController().signal } as never, PROFILE);
  if (Object.keys(tools).length < 6) throw new Error(`假 od-mcp 沒有連上：${Object.keys(tools).join(',')}`);
}

async function once(variant: string, n: number) {
  const dataDir = fs.mkdtempSync(path.join(root, 'data-'));
  const own = path.join(dataDir, 'files', '助理的資料夾');
  fs.mkdirSync(own, { recursive: true });
  const svc = new MastraService({ dataDir });
  svc.mcp = mgr!;
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
  });
  const t0 = Date.now();
  const r = queue.send({
    text: Q,
    resourceId: PROFILE,
    llm: llm(),
    maxSteps: 12,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    ownFolder: own,
    appDataDir: dataDir,
    mcpServers: ['od'],
  } as AgentChatSendArgs);
  const mine = () => events.filter((e) => e.runId === r.runId);
  const answered = new Set<string>();
  for (let i = 0; i < 6000 && !mine().some((e) => e.type === 'finish'); i++) {
    for (const e of mine())
      if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
        answered.add(e.toolCallId);
        queue.respond(r.runId, { decision: 'allow' });
      }
    await new Promise((x) => setTimeout(x, 100));
  }
  if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
  const ev = mine();
  const results = new Map(ev.flatMap((e) => (e.type === 'toolResult' ? [[e.toolCallId, e] as const] : [])));
  const calls = ev.flatMap((e) => {
    if (e.type !== 'toolCall') return [];
    const res = results.get(e.toolCallId) as { isError?: boolean; result?: unknown } | undefined;
    const args = (e.args ?? {}) as Record<string, unknown>;
    return [
      {
        name: e.toolName.replace(/^od_mcp_/, ''),
        args,
        noFilter: NEEDS_FILTER.test(e.toolName) && !FILTERS.some((f) => args[f] !== undefined && args[f] !== ''),
        error: res?.isError ?? false,
        result: JSON.stringify(res?.result ?? '').slice(0, 300),
      },
    ];
  });
  const firstFail = calls.findIndex((c) => c.noFilter);
  const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
  const reasoning = ev.flatMap((e) => (e.type === 'reasoning' ? [e.text] : [])).join('');
  const row = {
    情況: variant,
    次: n,
    秒: Math.round((Date.now() - t0) / 1000),
    工具: calls.map((c) => `${c.name}(${Object.keys(c.args).join(',')})${c.error ? '✗' : ''}`).join(' → ') || '（沒有）',
    不帶條件的呼叫: calls.filter((c) => c.noFilter).length,
    失敗後又不帶條件: firstFail < 0 ? 0 : calls.slice(firstFail + 1).filter((c) => c.noFilter).length,
    有沒有用V027查明細: calls.some((c) => c.name === 'get_order_items' && c.args.vendor_code === 'V027'),
    回答開頭: answer.slice(0, 160),
    錯誤: ev.flatMap((e) => (e.type === 'error' ? [`${e.category}：${e.message} ${e.detail ?? ''}`] : [])).join(' | '),
  };
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, `${variant}-${n}.json`), JSON.stringify({ row, calls, reasoning, answer }, null, 2));
  rows.push(row);
  console.log('FINAL', JSON.stringify(row));
  fs.writeFileSync(`${DIR}/out.json`, `${JSON.stringify({ 每次: rows }, null, 2)}\n`);
}

it('技術驗證 106', async () => {
  for (const v of VARIANTS) {
    await connect(v);
    for (let n = 1; n <= RUNS; n++) await once(v, n);
  }
});
