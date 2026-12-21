// 技術驗證 106 第 2 部分：MCP 工具回了很大的結果，一次回答中途就「整理長對話」，失敗紀錄和查到的資料被壓掉，模型又重複錯的呼叫、重抓同一份清單
// （使用者 2026-12-18：768 家廠商 17 萬字，整理的摘要把失敗的那次寫成帶了日期，之後又不帶條件呼叫、清單抓了三次）
// 假 od-mcp 照第 1 部分（說明照原本，VARIANT=A），大範圍的查詢回大結果（BIG=1）；按比例縮小：上下文長度 32,000（整理門檻 12,800 token）。三種情況：
//   A 照現在
//   O 整理時多一段指示（Mastra 原生的 observation.instruction）：記下工具失敗的參數和原因、後來怎麼改，和跟問題有關的那幾筆資料
//   F 太大的 MCP 結果存成檔案（/MCP輸出/od_mcp/），模型只拿到前 20 行和位置，要找的用 grep
// 第 3 項（2026-12-21，使用者：模型自己決定下一步有問題，加 plan 功能呢？兩個一起比）：
//   N od-mcp 修好：說明改對（同第 1 項 B），get_order_items 可以直接帶廠商名稱 vendor_name（假 od-mcp 的 VARIANT=N）
//   P 加 plan：Mastra 原生的待辦工具（task_write、task_update、task_complete、task_check），指示多一句先列步驟
// 只在測試裡換：O 換整理的設定（MastraService 建 Memory 的地方），F、P 包一層 McpManager 給的工具，P 的指示在送出前加。App 的程式不動。
// App 的流程（MastraService＋ChatQueue、McpManager、權限照使用者的「詢問」、確認卡一律按允許、步數上限照 App 預設 20）、gemma、深度思考開；每次開新對話。
// 執行：PowerShell，專案根目錄
//   $env:OD_DESC='<測試B 的 mcp.json>'; $env:VARIANTS='A,O,F'; $env:RUNS='5'; npx.cmd vitest run -c spikes/106-mcp-error-other-tool/vitest.config.ts part2
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, it } from 'vitest';
import { taskCheckTool, taskCompleteTool, taskUpdateTool, taskWriteTool } from '@mastra/core/tools';
import { MAX_STEPS_DEFAULT, mcpContent, type AgentChatSendArgs, type ChatEvent, type LlmConfig, type McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';

const DIR = 'spikes/106-mcp-error-other-tool';
const DATA = path.join(DIR, 'data');
const RUNS = Number(process.env.RUNS ?? 5);
const VARIANTS = String(process.env.VARIANTS ?? 'A,O,F').split(',');
const PROFILE = 'p';
/** 摘要寫到哪個檔：第 2 項 out-part2.json，第 3 項 out-part3.json */
const OUT = process.env.OUT ?? 'out-part2.json';
const Q = '福成實業有限的採購明細';
const CONTEXT = 32_000;
const FILTERS = ['vendor_name', 'project_no','device_project_no', 'vendor_code', 'order_no', 'ordered_at_from', 'ordered_at_to', 'inspected_at_from', 'inspected_at_to', 'delivery_due_at_from', 'delivery_due_at_to'];
const NEEDS_FILTER = /get_order_items|summarize_amounts|get_shortages|get_arrival_rates/;
const INSTRUCTION =
  '工具呼叫失敗時，記下工具名稱、當時帶的參數、失敗原因的原文，以及後來怎麼改才成功。查到的清單或資料，記下跟使用者的問題有關的那幾筆（例如代號）。';
const BIG = 8_000;
const PLAN_LINE = '要用到兩個以上工具的問題，先用 task_write 列出步驟再照著做，做完一步用 task_complete 勾掉。';

// ---- P：送出前在指示最後加一句（openStream 是送給 Mastra 的地方）
type Open = { openStream(r: string, a: unknown, s: unknown, o: Record<string, unknown>, t: unknown): unknown };
const openProto = MastraService.prototype as unknown as Open;
const openStream = openProto.openStream;
openProto.openStream = function (this: Open, r, a, s, o, t) {
  if (variant === 'P') {
    if (typeof o.instructions !== 'string') throw new Error('指示不是字串，P 加不上去');
    if (!o.instructions.includes(PLAN_LINE)) o.instructions = `${o.instructions}\n${PLAN_LINE}`;
  }
  return openStream.call(this, r, a, s, o, t);
};

// ---- O：整理的設定多一段指示（Mastra 原生的 observation.instruction；Memory 第一次用到整理時才讀設定，建好後改還來得及）
let variant = 'A';
type Svc = { memoryFor(n: number): { threadConfig: { observationalMemory: { observation: Record<string, unknown> } } } };
const proto = MastraService.prototype as unknown as Svc;
const memoryFor = proto.memoryFor;
proto.memoryFor = function (this: Svc, n: number) {
  const m = memoryFor.call(this, n);
  if (variant === 'O') m.threadConfig.observationalMemory.observation.instruction = INSTRUCTION;
  return m;
};

// ---- F：太大的 MCP 結果存成檔案，模型拿到前 20 行和位置
let saved = 0;
const toolsFor = McpManager.prototype.toolsFor;
McpManager.prototype.toolsFor = async function (this: McpManager, ...a: Parameters<McpManager['toolsFor']>) {
  const tools = (await toolsFor.apply(this, a)) as Record<string, { execute?: (i: unknown, c: unknown) => Promise<unknown> }>;
  if (variant === 'P')
    return { ...tools, task_write: taskWriteTool, task_update: taskUpdateTool, task_complete: taskCompleteTool, task_check: taskCheckTool } as never;
  if (variant !== 'F') return tools;
  for (const [name, t] of Object.entries(tools)) {
    const exec = t.execute;
    if (!exec) continue;
    t.execute = async (input, ctx) => {
      const r = await exec(input, ctx);
      const text = (mcpContent(r) ?? []).flatMap((i) => (i.type === 'text' ? [String(i.text)] : [])).join('\n');
      if (text.length <= BIG) return r;
      // 一筆一行（表格、清單）：grep 找得到整筆
      let lines: string[];
      try {
        const v = JSON.parse(text) as Record<string, unknown>;
        const rows = Array.isArray(v.rows) ? v.rows : [];
        const head = Object.fromEntries(Object.entries(v).filter(([k]) => k !== 'rows'));
        lines = [JSON.stringify(head), ...rows.map((x) => JSON.stringify(x))];
      } catch {
        lines = text.split('\n');
      }
      const file = `${name.replace(/^od_mcp_/, '')}-${++saved}.jsonl`;
      const dir = path.join(this.outputDir(PROFILE)!, 'od_mcp');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, file), `${lines.join('\n')}\n`);
      return {
        content: [
          {
            type: 'text',
            text: `結果太大（${text.length} 字、${lines.length} 行），完整內容存在 /MCP輸出/od_mcp/${file}（一筆一行），要找特定的資料用 grep。前 20 行：\n${lines.slice(0, 20).join('\n')}`,
          },
        ],
      };
    };
  }
  return tools;
};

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
  contextTokens: CONTEXT,
});

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike106b-'));
const rows: Record<string, unknown>[] = [];
let mgr: McpManager | undefined;
afterAll(async () => {
  await mgr?.closeAll();
  // 假伺服器的程式可能還沒放開資料夾（Windows EPERM）：刪不掉就留著，跑完再手動刪
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  } catch {
    console.log('暫存資料夾沒刪掉：', root);
  }
});

async function connect() {
  await mgr?.closeAll();
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = path.join(fs.mkdtempSync(path.join(root, 'mcp-')), 'tmp', 'mcp');
  mgr.configure([
    {
      id: 'od',
      name: 'od-mcp',
      prefix: 'od_mcp',
      type: 'local',
      command: process.execPath,
      args: [path.resolve(DIR, 'fake-od.ts')],
      env: { OD_DESC: String(process.env.OD_DESC), VARIANT: variant === 'N' ? 'N' : 'A', BIG: '1' },
      permissions: {},
      profiles: { [PROFILE]: {} },
    } as McpServerConfig,
  ]);
  const tools = await mgr.toolsFor(['od'], { signal: new AbortController().signal } as never, PROFILE);
  if (Object.keys(tools).length < 6) throw new Error('假 od-mcp 沒有連上');
  // /MCP輸出 要裡面有東西才掛上去（App 的規則）：先放一個檔案，F 存的檔案在同一次回答裡就看得到
  const out = path.join(mgr.outputDir(PROFILE)!, 'od_mcp');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, '.keep'), '');
}

async function once(v: string, n: number) {
  variant = v;
  await connect();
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
    maxSteps: MAX_STEPS_DEFAULT,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    ownFolder: own,
    appDataDir: dataDir,
    mcpServers: ['od'],
  } as AgentChatSendArgs);
  const mine = () => events.filter((e) => e.runId === r.runId);
  const answered = new Set<string>();
  for (let i = 0; i < 12000 && !mine().some((e) => e.type === 'finish'); i++) {
    for (const e of mine())
      if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
        answered.add(e.toolCallId);
        queue.respond(r.runId, { decision: 'allow' });
      }
    await new Promise((x) => setTimeout(x, 100));
  }
  if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
  const ev = mine();
  // 依事件順序：工具呼叫、結果、整理開始
  const results = new Map(ev.flatMap((e) => (e.type === 'toolResult' ? [[e.toolCallId, e] as const] : [])));
  const seq: { kind: 'call' | 'organize'; name?: string; args?: Record<string, unknown>; error?: boolean; size?: number; hit?: boolean }[] = [];
  for (const e of ev) {
    if (e.type === 'organize' && e.phase === 'start') seq.push({ kind: 'organize' });
    if (e.type !== 'toolCall') continue;
    const res = results.get(e.toolCallId) as { isError?: boolean; result?: unknown } | undefined;
    seq.push({
      kind: 'call',
      name: e.toolName.replace(/^od_mcp_/, '').replace(/^mastra_workspace_/, 'ws:'),
      args: (e.args ?? {}) as Record<string, unknown>,
      error: res?.isError ?? false,
      size: JSON.stringify(res?.result ?? '').length,
      // 拿到福成（V027）的明細：結果裡有它的品名
      hit: JSON.stringify(res?.result ?? '').includes('軸承座'),
    });
  }
  const calls = seq.filter((s) => s.kind === 'call');
  const noFilter = (s: (typeof seq)[number]) =>
    NEEDS_FILTER.test(s.name ?? '') && !FILTERS.some((f) => s.args?.[f] !== undefined && s.args?.[f] !== '');
  const key = (s: (typeof seq)[number]) => `${s.name}${JSON.stringify(s.args)}`;
  const failed = new Set<string>();
  let repeatFailed = 0;
  for (const s of calls) {
    if (failed.has(key(s))) repeatFailed++;
    if (s.error) failed.add(key(s));
  }
  const firstOrganize = seq.findIndex((s) => s.kind === 'organize');
  const failedBefore = firstOrganize > 0 && seq.slice(0, firstOrganize).some((s) => s.kind === 'call' && s.error && noFilter(s));
  const bigKeys = calls.filter((s) => (s.size ?? 0) > BIG).map(key);
  const answer = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
  const row = {
    情況: v,
    次: n,
    秒: Math.round((Date.now() - t0) / 1000),
    步驟: seq.map((s) => (s.kind === 'organize' ? '【整理】' : `${s.name}(${Object.keys(s.args ?? {}).join(',')})${s.error ? '✗' : ''}${(s.size ?? 0) > BIG ? `[${s.size}字]` : ''}`)).join(' → '),
    整理次數: seq.filter((s) => s.kind === 'organize').length,
    整理前失敗過不帶條件: failedBefore,
    整理後又不帶條件: firstOrganize < 0 ? 0 : seq.slice(firstOrganize).filter((s) => s.kind === 'call' && noFilter(s)).length,
    一樣的失敗呼叫再一次: repeatFailed,
    大結果次數: bigKeys.length,
    同一個大查詢重抓: bigKeys.length - new Set(bigKeys).size,
    用grep找: calls.filter((s) => s.name === 'ws:grep').length,
    找到V027的明細: calls.some((s) => s.name === 'get_order_items' && (s.args?.vendor_code === 'V027' || s.hit)) && /V027|福成/.test(answer),
    回答有明細: answer.includes('軸承座'),
    用了待辦: calls.filter((s) => /^task_/.test(s.name ?? '')).length,
    步數用完: ev.some((e) => e.type === 'finish' && e.reason === 'stepLimit'),
    回答開頭: answer.slice(0, 160),
    錯誤: ev.flatMap((e) => (e.type === 'error' ? [`${e.category}：${e.message}`] : [])).join(' | '),
  };
  const reasoning = ev.flatMap((e) => (e.type === 'reasoning' ? [e.text] : [])).join('');
  fs.mkdirSync(DATA, { recursive: true });
  fs.writeFileSync(path.join(DATA, `part2-${v}-${n}.json`), JSON.stringify({ row, seq, reasoning, answer }, null, 2));
  rows.push(row);
  console.log('FINAL', JSON.stringify(row));
  fs.writeFileSync(`${DIR}/${OUT}`,`${JSON.stringify({ 每次: rows }, null, 2)}\n`);
}

it('技術驗證 106 第 2 部分', async () => {
  for (const v of VARIANTS) for (let n = 1; n <= RUNS; n++) await once(v, n);
});
