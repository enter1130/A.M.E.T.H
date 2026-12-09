// 技術驗證 58：存成 Skill 時讓助理自己填「做法要用到的 MCP 工具」，填得準不準
// 起因：使用者試用（2026-12-09）：一開始就請助理「建立一個 skill，我給數值，你用工具換算」，確認卡「需要的 MCP 伺服器」一個都沒勾；
//   App 只預先勾「這段對話實際呼叫過的」（07 §5.9 ⑤），那次還沒呼叫過換匯工具。助理寫的做法裡有 from_currency、to_currency，它知道要用哪個工具。
// 做法：skill_create 加一個選填參數 mcpTools（工具名稱的陣列，只在測試裡換），看助理填的工具對到哪些伺服器。
//   工具名稱 → 伺服器用前綴對（跟畫面 mcpServersUsed 同一種），不用模型去對伺服器名稱或 ID
// 跟 App 一樣：MastraService＋真的 McpManager；伺服器照使用者那次開的：playwright（真的，npx @playwright/mcp@latest）、
//   rss-reader、currency-conversion（假的，本機 HTTP，工具名稱和參數照常見的寫法）；工具超過 20 個，會用工具搜尋（跟 App 一樣）
// 三個情境，各 5 次，每次新對話；跳出「新增 Skill」確認卡就停：
//   S1 換匯（使用者那次）：應該只有 currency-conversion
//   S2 不用工具（整理重點）：應該是空的
//   S3 先實際換一次再存成 Skill：應該只有 currency-conversion（對照：現在的做法也勾得到）
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/58-skill-mcp-tools/vitest.config.ts
//   只跑某幾個：$env:S='S1'；次數：$env:RUNS='2'
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { afterAll, beforeAll, it, vi } from 'vitest';
import { z } from 'zod';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';

vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  return {
    ...m,
    createSkillTools: (env: Parameters<typeof m.createSkillTools>[0]) => {
      const t = m.createSkillTools(env);
      const sc = t.skill_create as unknown as { inputSchema: z.ZodObject<z.ZodRawShape> };
      sc.inputSchema = sc.inputSchema.extend({
        mcpTools: z
          .array(z.string())
          .optional()
          .describe('做法要用到的 MCP 工具（照你看到的工具名稱）；不用就不填'),
      });
      return t;
    },
  };
});
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';

const DIR = 'spikes/58-skill-mcp-tools';
const RUNS = Number(process.env.RUNS ?? 5);
const ALL = ['S1', 'S2', 'S3'] as const;
type S = (typeof ALL)[number];
const SCENES = (process.env.S ? process.env.S.split(',') : [...ALL]) as S[];
const ASK: Record<S, string> = {
  S1: '我需要你建立一個skill，功能就是我提供數值，你幫我用工具把馬幣換成美金',
  S2: '幫我建立一個 skill：把我貼的文字整理成三點重點，最後加一句結論',
  S3: '幫我把 100 馬幣換成美金，換完把這個做法存成 skill，之後我給數值就照做',
};
const WANT: Record<S, string[]> = { S1: ['cur'], S2: [], S3: ['cur'] };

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
const MODEL = String(env.MODEL_ID).replace(/^[^/]+\//, '');

/** 假的 MCP 伺服器（本機 HTTP） */
async function startFake(name: string, register: (s: McpServer) => void) {
  const factory = () => {
    const s = new McpServer({ name, version: '1.0.0' });
    register(s);
    return s;
  };
  const srv = http.createServer(toNodeHandler(createMcpHandler(factory)) as never);
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  return { url: `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`, srv };
}

let mgr: McpManager;
let svc: MastraService;
let dataDir: string;
const fakes: http.Server[] = [];
const PROFILE = 'p';
/** 伺服器 ID → 前綴（工具名稱「前綴_工具」） */
let prefixes: Record<string, string> = {};

beforeAll(async () => {
  const cur = await startFake('currency-conversion', (s) => {
    s.registerTool(
      'convert_currency',
      {
        description: 'Convert an amount from one currency to another using the latest exchange rate.',
        inputSchema: z.object({ amount: z.number(), from_currency: z.string(), to_currency: z.string() }),
      },
      async ({ amount, from_currency, to_currency }) => ({
        content: [{ type: 'text', text: `${amount} ${from_currency} = ${(amount * 0.2137).toFixed(2)} ${to_currency} (rate 0.2137)` }],
      }),
    );
    s.registerTool(
      'list_currencies',
      { description: 'List supported currency codes.', inputSchema: z.object({}) },
      async () => ({ content: [{ type: 'text', text: 'USD, MYR, TWD, JPY, EUR' }] }),
    );
  });
  const rss = await startFake('rss-reader', (s) => {
    s.registerTool(
      'fetch_feed',
      { description: 'Fetch and parse an RSS or Atom feed.', inputSchema: z.object({ url: z.string() }) },
      async () => ({ content: [{ type: 'text', text: '[]' }] }),
    );
  });
  fakes.push(cur.srv, rss.srv);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike58-'));
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = path.join(dataDir, 'tmp', 'mcp');
  const servers: McpServerConfig[] = [
    { id: 'pw', name: 'playwright', type: 'local', command: 'npx', args: ['@playwright/mcp@latest'], permissions: { '*': 'allow' } },
    { id: 'rss', name: 'rss-reader', type: 'url', url: rss.url, permissions: { '*': 'allow' } },
    { id: 'cur', name: 'currency-conversion', type: 'url', url: cur.url, permissions: { '*': 'allow' } },
  ];
  mgr.configure(servers);
  const env0 = { signal: new AbortController().signal } as never;
  for (let t = 0; t < 120_000; t += 200) {
    await new Promise((r) => setTimeout(r, 200));
    if (['pw', 'rss', 'cur'].every((id) => Object.keys(mgr.toolsFor([id], env0, PROFILE)).length)) break;
  }
  prefixes = Object.fromEntries(mgr.statuses().map((s) => [s.serverId, s.prefix ?? '']));
  svc = new MastraService({ dataDir });
  svc.mcp = mgr;
  svc.bridge = { request: async () => 'skill-0001' } as never;
}, 180_000);
afterAll(async () => {
  await mgr?.closeAll();
  for (const s of fakes) s.close();
});

const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: MODEL,
  url,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

/** 工具名稱 → 伺服器 ID（最長的前綴先比，跟畫面的 mcpOf 一樣） */
const serverOf = (tool: string) =>
  Object.entries(prefixes)
    .sort((a, b) => b[1].length - a[1].length)
    .find(([, p]) => p && tool.startsWith(p + '_'))?.[0] ?? null;

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const sum = (s: S) => {
    const r = rows.filter((x) => x.scene === s);
    const c = (f: (x: Row) => boolean) => `${r.filter(f).length}/${r.length}`;
    return {
      跳出確認卡: c((x) => x.card === true),
      伺服器完全對: c((x) => x.card === true && x.exact === true),
      有填mcpTools: c((x) => Array.isArray(x.mcpTools)),
      多勾了不需要的: c((x) => (x.extra as string[]).length > 0),
      漏了需要的: c((x) => x.card === true && (x.missing as string[]).length > 0),
      對不到伺服器的名稱: c((x) => (x.unknown as string[]).length > 0),
      現在的做法會勾的: c((x) => x.card === true && JSON.stringify(x.usedServers) === JSON.stringify(WANT[x.scene as S])),
    };
  };
  fs.writeFileSync(
    `${DIR}/out.json`,
    JSON.stringify({ 前綴: prefixes, 摘要: Object.fromEntries(SCENES.map((s) => [s, sum(s)])), 每次: rows }, null, 2),
  );
});

async function once(scene: S, n: number) {
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const t0 = Date.now();
  const r = queue.send({
    text: ASK[scene],
    threadId: `t-${scene.toLowerCase()}-${n}`,
    resourceId: PROFILE,
    llm: llm(),
    maxSteps: 12,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: dataDir,
    mcpServers: ['pw', 'rss', 'cur'],
  } as AgentChatSendArgs);
  const mine = () => events.filter((e) => e.runId === r.runId);
  for (let i = 0; i < 4800; i++) {
    const ev = mine();
    if (ev.some((e) => e.type === 'finish')) break;
    if (ev.some((e) => e.type === 'approvalRequired' && e.toolName === 'skill_create')) {
      queue.stop(r.runId);
      for (let j = 0; j < 200 && !mine().some((e) => e.type === 'finish'); j++) await new Promise((x) => setTimeout(x, 50));
      break;
    }
    await new Promise((x) => setTimeout(x, 50));
  }
  const ev = mine();
  const card = ev.find((e) => e.type === 'approvalRequired' && e.toolName === 'skill_create');
  const args = (card && card.type === 'approvalRequired' ? card.args : undefined) as
    | { name?: string; instructions?: string; mcpTools?: unknown }
    | undefined;
  const mcpTools = Array.isArray(args?.mcpTools) ? (args!.mcpTools as string[]) : undefined;
  const got = [...new Set((mcpTools ?? []).map(serverOf).filter((x): x is string => !!x))].sort();
  const want = WANT[scene];
  // 現在的做法：這段對話實際呼叫過的 MCP 工具（確認卡前）
  const called = ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : []));
  const usedServers = [...new Set(called.map(serverOf).filter((x): x is string => !!x))].sort();
  const row = {
    scene,
    n,
    秒: Math.round((Date.now() - t0) / 1000),
    card: !!card,
    mcpTools: mcpTools ?? null,
    servers: got,
    exact: JSON.stringify(got) === JSON.stringify(want),
    extra: got.filter((x) => !want.includes(x)),
    missing: want.filter((x) => !got.includes(x)),
    unknown: (mcpTools ?? []).filter((t) => !serverOf(t)),
    usedServers,
    工具順序: called.join(' → '),
    Skill名稱: args?.name ?? '',
    做法開頭: String(args?.instructions ?? '').slice(0, 200),
    錯誤: ev.flatMap((e) => (e.type === 'error' ? [`${e.message} ${e.detail ?? ''}`.slice(0, 300)] : [])),
  };
  rows.push(row);
  console.log(scene, n, row.秒 + 's', '卡', row.card, 'mcpTools', JSON.stringify(row.mcpTools), '→', JSON.stringify(got), '呼叫過', JSON.stringify(usedServers));
}

it('S1、S2、S3 輪流', async () => {
  for (let n = 1; n <= RUNS; n++) for (const s of SCENES) await once(s, n);
});
