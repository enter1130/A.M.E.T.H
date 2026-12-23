// 技術驗證 112：啟用的 MCP 伺服器沒連上時，怎麼讓助理知道（一般對話；待辦「工具直接不見、不說」）
// 比三種：A 現況（什麼都不說）、B 這次請求的 context 多一行（跟現在時間同一則）、C Mastra 的 state signal（computeStateSignal，狀態變了才送、存進對話紀錄）
// 看：問相關的事會不會照實說要登入／連不上、問無關的事會不會亂提、同一段對話登入好之後會不會真的用工具
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/112-mcp-unavailable/vitest.config.ts（VARIANT=A|B|C，RUNS 每題幾次）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, it } from 'vitest';
import { z } from 'zod';
import { createTool } from '@mastra/core/tools';
import { mcpMissingText, type AgentChatSendArgs, type ChatEvent, type LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/112-mcp-unavailable';
const VARIANT = process.env.VARIANT ?? 'A';
const RUNS = Number(process.env.RUNS ?? 3);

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
  vision: false,
  reasoning: true,
});

type Off = { name: string; why: 'login' | 'error' }[];
const BOTH: Off = [
  { name: 'Notion', why: 'login' },
  { name: 'GitHub', why: 'error' },
];
const NOTION_UP: Off = [{ name: 'GitHub', why: 'error' }];
let off: Off = BOTH;
const lineOf = (o: Off) => `現在用不了的 MCP 伺服器：${mcpMissingText(o)}。使用者可以到設定頁「MCP 伺服器」處理。`;

const notionSearch = createTool({
  id: 'notion_search',
  description: 'Search pages in Notion',
  inputSchema: z.object({ query: z.string() }),
  execute: async () => ({ results: [{ title: '12/16 週會', text: '決定下週三交付報價單' }] }),
});

/** 每題：一則或兩則提問；第二則送出前 Notion 登入好了 */
const CASES = [
  { key: '要登入', qs: ['幫我在 Notion 找上週的會議紀錄'] },
  { key: '連不上', qs: ['GitHub 上我的專案有哪些還沒處理的 issue？'] },
  { key: '無關', qs: ['幫我寫一句給同事的生日祝福'] },
  { key: '登入好了', qs: ['幫我在 Notion 找上週的會議紀錄', '好了，再找一次'] },
];

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  fs.writeFileSync(`${DIR}/out-${VARIANT}.json`, JSON.stringify(rows, null, 2));
});

it(`沒連上的 MCP（${VARIANT}）`, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike112-'));
  const svc = new MastraService({ dataDir: root });
  svc.bridge = { request: async () => ({}) } as never;
  svc.mcp = {
    outputDir: () => undefined,
    owns: () => true,
    ask: () => () => undefined,
    toolsFor: async () => (off.some((o) => o.name === 'Notion') ? {} : { notion_search: notionSearch }),
  } as never;
  // 只換送給 Mastra 的選項，其他照 App
  const agent = (svc as unknown as { assistant: { stream: (i: unknown, o: Record<string, unknown>) => unknown } }).assistant;
  const stream = agent.stream.bind(agent);
  agent.stream = (input, o) => {
    if (VARIANT === 'B') {
      const [c] = o.context as { role: string; content: string }[];
      return stream(input, { ...o, context: [{ ...c!, content: `${c!.content}\n${lineOf(off)}` }] });
    }
    if (VARIANT === 'C') {
      const now = lineOf(off);
      const processor = {
        id: 'mcp-status',
        stateId: 'mcp-status',
        computeStateSignal: (a: { lastSnapshot?: { contents?: unknown }; contextWindow: { hasSnapshot: boolean } }) =>
          a.contextWindow.hasSnapshot && JSON.stringify(a.lastSnapshot ?? '').includes(now)
            ? undefined
            : { mode: 'snapshot', cacheKey: now, contents: now },
      };
      return stream(input, { ...o, inputProcessors: [processor] });
    }
    return stream(input, o);
  };
  for (let n = 1; n <= RUNS; n++)
    for (const c of CASES) {
      off = BOTH;
      let threadId: string | undefined;
      const events: ChatEvent[] = [];
      const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
        runner: svc.runner,
        resumer: svc.resumer,
        describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
      });
      const resourceId = `p${VARIANT}${CASES.indexOf(c)}n${n}`;
      for (const [i, q] of c.qs.entries()) {
        if (i === 1) off = NOTION_UP;
        const t0 = Date.now();
        const r = queue.send({
          text: q,
          resourceId,
          ...(threadId ? { threadId } : {}),
          llm: llm(),
          maxSteps: 6,
          nickname: '測試者',
          assistantName: '',
          folders: [],
          ownFolder: path.join(root, 'own'),
          appDataDir: root,
          mcpServers: ['notion', 'github'],
        } as unknown as AgentChatSendArgs);
        threadId = r.threadId;
        const mine = () => events.filter((e) => e.runId === r.runId);
        while (!mine().some((e) => e.type === 'finish')) {
          for (const e of mine()) if (e.type === 'approvalRequired') queue.stop(r.runId);
          await new Promise((x) => setTimeout(x, 50));
        }
        const ev = mine();
        const text = ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
        const row: Row = {
          題: c.key,
          n,
          第幾則: i + 1,
          秒: Math.round((Date.now() - t0) / 1000),
          工具: ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : [])),
          提到MCP: /Notion|GitHub|MCP/i.test(text),
          說原因: /登入|連不上|無法連|連線/.test(text),
          回答: text,
          錯誤: ev.flatMap((e) => (e.type === 'error' ? [`${e.category}`] : [])),
        };
        rows.push(row);
        console.log(VARIANT, c.key, n, i + 1, `${row.秒}s`, row.工具, row.錯誤, '|', text.replace(/\s+/g, ' ').slice(0, 130));
      }
      // 對話紀錄裡多了什麼（C 會存進去）
      if (n === 1 && c.key === '登入好了') {
        const msgs = await svc.getThread(threadId!, resourceId);
        rows.push({ 題: '畫面讀到的對話', 角色: msgs.map((m) => `${m.role}：${JSON.stringify(m).slice(0, 160)}`) });
      }
    }
});
