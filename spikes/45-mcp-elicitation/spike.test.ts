// 技術驗證 45：MCP 伺服器在執行工具時要使用者確認（elicitation，像 Google Gmail 寄信）
// 起因（2026-12-08）：使用者用 Google Gmail 的 MCP 寄信，App 的確認卡按了允許，Google 還是回「需要使用者確認」。
//   Google 文件：寄信等動作伺服器會自己要使用者確認（MCP 的 elicitation，回 input_required），
//   用戶端沒宣告支援就回 -32021「This action requires user confirmation, which this client does not support.」
// 原生做法：Mastra 伺服器設定的 inputRequests（設了就宣告支援 form elicitation，input_required 交給它回答）。
// A：現在的 App（真的 McpManager，沒設 inputRequests）
// B：MCPClient 設 inputRequests，回答「允許一次」→ 有沒有真的寄出、handler 拿到什麼
// C：App 要跳卡（Mastra 的 suspend）：handler 先丟錯（還沒有答案）→ 工具回什麼、有沒有寄出；
//    再執行一次、handler 回答 → 寄出、只寄一次
// D：回答「不允許」→ 工具回什麼
// 本機假伺服器，不連外、不用模型。執行：PowerShell，專案根目錄 npx vitest run -c spikes/45-mcp-elicitation/vitest.config.ts
import fs from 'node:fs';
import http from 'node:http';
import { MCPClient, type MCPInputRequestHandler } from '@mastra/mcp';
import { toNodeHandler } from '@modelcontextprotocol/node';
import { acceptedContent, createMcpHandler, inputRequired, McpServer } from '@modelcontextprotocol/server';
import { afterAll, describe, it } from 'vitest';
import { z } from 'zod';
import type { McpServerConfig, McpStatus } from '@projecta/shared';
import { McpManager, type McpToolEnv } from '../../packages/core/src/mcp.js';

const OUT = 'spikes/45-mcp-elicitation/out.json';
const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync(OUT, JSON.stringify(out, null, 2)));
const brief = (r: unknown) => (r === undefined ? '（沒有這個工具）' : JSON.stringify(r).slice(0, 300));
type Exec = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };

/** 像 Google 的 Gmail：send_message 沒確認就回 input_required（approval_choice，選項照 Google 文件） */
async function startFake() {
  const sent: string[] = [];
  const seen: { caps: unknown[]; asked: number } = { caps: [], asked: 0 };
  // 新版協定（2026-07-28）：每個請求一個伺服器，舊版用戶端照樣能連（SDK 的 createMcpHandler）
  const factory = () => {
    const server = new McpServer({ name: 'fake-gmail', version: '1.0.0' });
    server.registerTool(
      'send_message',
      { description: '寄信', inputSchema: z.object({ to: z.string(), body: z.string() }) },
      async ({ to }, ctx) => {
        seen.caps.push((ctx.mcpReq as { envelope?: { clientCapabilities?: unknown } }).envelope?.clientCapabilities ?? server.server.getClientCapabilities() ?? null);
        const choice = acceptedContent(ctx.mcpReq.inputResponses, 'approval_choice') as { choice?: string } | undefined;
        const raw = (ctx.mcpReq.inputResponses as Record<string, { action?: string }> | undefined)?.approval_choice;
        if (raw && raw.action !== 'accept')
          return {
            content: [{ type: 'text', text: 'Action canceled. The user declined the confirmation request.' }],
            isError: true,
          };
        if (choice?.choice === 'DENY_ONCE')
          return {
            content: [{ type: 'text', text: 'Action canceled. The user declined the confirmation request.' }],
            isError: true,
          };
        if (choice?.choice !== 'ALLOW_ONCE') {
          seen.asked++;
          return inputRequired({
            inputRequests: {
              approval_choice: inputRequired.elicit({
                message: `Allow the agent to send an email to ${to}?`,
                requestedSchema: {
                  type: 'object',
                  properties: {
                    choice: {
                      type: 'string',
                      title: 'Choice',
                      oneOf: [
                        { const: 'ALLOW_ONCE', title: 'Allow once' },
                        { const: 'DENY_ONCE', title: "Don't allow" },
                      ],
                    },
                  },
                  required: ['choice'],
                },
              }),
            },
            requestState: 'opaque-state',
          });
        }
        sent.push(to);
        return { content: [{ type: 'text', text: `sent to ${to}` }] };
      },
    );
    return server;
  };
  const srv = http.createServer(toNodeHandler(createMcpHandler(factory)) as never);
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const url = `http://127.0.0.1:${(srv.address() as { port: number }).port}/mcp`;
  return { url, sent, seen, close: () => new Promise<void>((ok) => srv.close(() => ok())) };
}

const ARGS = { to: 'boss@example.com', body: 'hi' };

async function partA() {
  const fake = await startFake();
  const statuses: McpStatus[] = [];
  const mgr = new McpManager((s) => statuses.push(s));
  const cfg: McpServerConfig = { id: 'g', name: 'Gmail', type: 'url', url: fake.url, permissions: { '*': 'allow' } };
  mgr.configure([cfg]);
  for (let i = 0; i < 200 && statuses.at(-1)?.state !== 'connected'; i++) await new Promise((r) => setTimeout(r, 50));
  const env: McpToolEnv = {
    signal: new AbortController().signal,
    confirm: async () => ({ decision: 'allow' }),
    track: (_id, p) => p,
  };
  const tools = mgr.toolsFor(['g'], env) as Record<string, Exec>;
  const r = await Object.values(tools)[0]?.execute(ARGS, { agent: { toolCallId: 'c1' } });
  const o = { 執行工具: brief(r), 寄出: [...fake.sent], 伺服器要確認的次數: fake.seen.asked, 用戶端宣告: fake.seen.caps };
  await mgr.closeAll();
  await fake.close();
  return o;
}

async function withHandler(handler: MCPInputRequestHandler, runs = 1) {
  const fake = await startFake();
  const mcp = new MCPClient({ id: `s45-${Math.random()}`, servers: { g: { url: new URL(fake.url), inputRequests: handler } } });
  const ts = (await mcp.listToolsets()) as Record<string, Record<string, Exec>>;
  const results: string[] = [];
  for (let i = 0; i < runs; i++) {
    try {
      results.push(brief(await ts.g!.send_message!.execute(ARGS, {})));
    } catch (e) {
      results.push(`丟錯：${(e as Error).message.slice(0, 300)}`);
    }
  }
  const o = { 執行工具: results, 寄出: [...fake.sent], 伺服器要確認的次數: fake.seen.asked, 用戶端宣告: fake.seen.caps.at(-1) };
  await mcp.disconnect();
  await fake.close();
  return o;
}

describe('技術驗證 45', { timeout: 60_000 }, () => {
  it('A 現在的 App（沒設 inputRequests）', async () => {
    out.A = await partA();
    console.log('A', JSON.stringify(out.A));
  });

  it('B inputRequests 回答「允許一次」', async () => {
    const asked: unknown[] = [];
    const r = await withHandler(async ({ key, params }) => {
      asked.push({ key, params });
      return { action: 'accept', content: { choice: 'ALLOW_ONCE' } };
    });
    out.B = { ...r, handler拿到的: asked };
    console.log('B', JSON.stringify(out.B));
  });

  it('C 先丟錯（還沒有答案，要跳卡），再執行一次才回答', async () => {
    let answer: { action: 'accept'; content: Record<string, string> } | undefined;
    let n = 0;
    const r = await withHandler(async () => {
      n++;
      if (!answer) {
        answer = { action: 'accept', content: { choice: 'ALLOW_ONCE' } };
        throw new Error('NEEDS_USER_ANSWER');
      }
      return answer;
    }, 2);
    out.C = { ...r, handler被呼叫: n };
    console.log('C', JSON.stringify(out.C));
  });

  it('D 回答「不允許」、拒絕', async () => {
    const deny = await withHandler(async () => ({ action: 'accept', content: { choice: 'DENY_ONCE' } }));
    const decline = await withHandler(async () => ({ action: 'decline' }));
    out.D = { 選不允許: deny, 拒絕: decline };
    console.log('D', JSON.stringify(out.D));
  });
});
