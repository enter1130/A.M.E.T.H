// 技術驗證 44：像 Google 的 MCP 伺服器（沒登入也能連線、列出工具，執行工具才檢查）要怎麼登入
// 起因（2026-12-08）：使用者加 Google 的 Gmail、Universal Search MCP，沒填用戶端 ID 也顯示「已登入」、按登入不開瀏覽器，
//   執行工具回「Permission denied on the service.」。Google 文件：tools/list 不用驗證、回 200。
//   Mastra 的 authenticate() 先連線，連上就結束，只有連線時被回 401 才開瀏覽器。
// A：現在的 App（McpManager）重現：狀態、按登入有沒有開瀏覽器、執行工具的結果（401、403 兩種伺服器）
// B：只用公開的零件自己走登入：Mastra 的 MCPOAuthClientProvider（beginAuthorizationSession、applyResolvedRedirectUrl、tokens）
//    ＋ createOAuthCallbackServer ＋ MCP SDK 的 auth()；確認會開瀏覽器、拿到 Token、工具用登入的身分執行
// 本機假伺服器，不連外。執行：PowerShell，專案根目錄 npx vitest run -c spikes/44-mcp-open-discovery/vitest.config.ts
import fs from 'node:fs';
import { auth } from '@modelcontextprotocol/client';
import { createOAuthCallbackServer, MCPClient, MCPOAuthClientProvider } from '@mastra/mcp';
import { afterAll, describe, expect, it } from 'vitest';
import type { McpServerConfig, McpStatus } from '@projecta/shared';
import { McpManager, type McpToolEnv } from '../../packages/core/src/mcp.js';
import { startFakeOAuthMcp, type FakeOAuthMcp } from '../../packages/core/src/testing/fake-oauth-mcp.js';

const OUT = 'spikes/44-mcp-open-discovery/out.json';
const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync(OUT, JSON.stringify(out, null, 2)));

const env: McpToolEnv = {
  signal: new AbortController().signal,
  confirm: async () => ({ decision: 'allow' }),
  track: (_id, p) => p,
};
type Exec = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const brief = (r: unknown) => (r === undefined ? '（沒有這個工具）' : JSON.stringify(r).slice(0, 200));

async function partA(kind: 401 | 403) {
  const fake: FakeOAuthMcp = await startFakeOAuthMcp({ openDiscovery: kind });
  const statuses: McpStatus[] = [];
  const opened: string[] = [];
  const mgr = new McpManager((s) => statuses.push(s), {
    save: async () => {},
    open: async (u) => {
      opened.push(u);
      await fake.browse(u);
    },
  });
  const last = () => statuses.filter((s) => s.profileId === 'me').at(-1);
  const cfg: McpServerConfig = {
    id: 'g',
    name: 'Google',
    type: 'url',
    url: fake.url,
    permissions: { '*': 'allow' },
    oauth: { clientId: fake.clientId, profiles: { me: {} } },
  };
  mgr.configure([cfg]);
  for (let i = 0; i < 200 && !['connected', 'needsLogin', 'error'].includes(last()?.state ?? ''); i++) await sleep(50);
  const before = last()?.state;
  mgr.login('g', 'me');
  for (let i = 0; i < 60; i++) await sleep(50);
  const afterLogin = { state: last()?.state, loggingIn: !!last()?.loggingIn };
  const tools = mgr.toolsFor(['g'], env, 'me') as Record<string, Exec>;
  let result: unknown;
  try {
    result = await Object.values(tools)[0]?.execute({}, { agent: { toolCallId: 'c1' } });
  } catch (e) {
    result = { thrown: (e as Error).message };
  }
  const r = {
    連上後的狀態: before,
    按登入後: afterLogin,
    拿到的工具: Object.keys(tools),
    開瀏覽器次數: opened.length,
    換Token次數: fake.seen.token.length,
    執行工具: brief(result),
    伺服器收到的呼叫: fake.seen.calls,
  };
  await mgr.closeAll();
  await fake.close();
  return r;
}

async function partB(kind: 401 | 403) {
  const fake = await startFakeOAuthMcp({ openDiscovery: kind });
  const opened: string[] = [];
  const redirectUrl = 'http://127.0.0.1:33444/oauth/callback';
  const provider = new MCPOAuthClientProvider({
    redirectUrl,
    clientMetadata: {
      client_name: 'spike44',
      redirect_uris: [redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    clientInformation: { client_id: fake.clientId },
    onRedirectToAuthorization: async (u: URL) => {
      opened.push(u.href);
      await fake.browse(u.href);
    },
  });
  const mcp = new MCPClient({ id: `spike44-${kind}`, servers: { g: { url: new URL(fake.url), authProvider: provider } } });
  const call = async () => {
    const ts = (await mcp.listToolsets()) as Record<string, Record<string, Exec>>;
    try {
      return await ts.g?.whoami?.execute({}, {});
    } catch (e) {
      return { thrown: (e as Error).message };
    }
  };
  const toolsBefore = Object.keys(((await mcp.listToolsets()) as Record<string, object>).g ?? {});
  const tokensBefore = !!(await provider.tokens());
  // 登入：照 Mastra authenticate() 的步驟，只是不靠連線時的 401 觸發，直接用 SDK 的 auth() 開始
  const state = await provider.beginAuthorizationSession();
  const cb = await createOAuthCallbackServer({ redirectUrl, state });
  provider.applyResolvedRedirectUrl(cb.url);
  let r1: string, r2: string;
  try {
    r1 = await auth(provider, { serverUrl: fake.url });
    const { code, iss } = await cb.waitForCode({ timeoutMs: 10_000 });
    r2 = await auth(provider, { serverUrl: fake.url, authorizationCode: code, ...(iss ? { iss } : {}) });
  } finally {
    provider.endAuthorizationSession();
    await cb.close();
  }
  const tokensAfter = !!(await provider.tokens());
  await mcp.reconnectServer('g');
  const result = await call();
  const r = {
    沒登入時拿得到的工具: toolsBefore,
    沒登入時有Token: tokensBefore,
    'auth()第一次': r1,
    'auth()換Token': r2,
    開瀏覽器次數: opened.length,
    登入後有Token: tokensAfter,
    執行工具: brief(result),
    伺服器收到的呼叫: fake.seen.calls,
  };
  await mcp.disconnect();
  await fake.close();
  return r;
}

describe('技術驗證 44', { timeout: 60_000 }, () => {
  for (const kind of [401, 403] as const) {
    it(`A 現在的 App（執行工具回 ${kind}）`, async () => {
      const r = await partA(kind);
      out[`A-${kind}`] = r;
      console.log(`A-${kind}`, JSON.stringify(r));
    });
    it(`B 用公開零件主動登入（執行工具回 ${kind}）`, async () => {
      const r = await partB(kind);
      out[`B-${kind}`] = r;
      console.log(`B-${kind}`, JSON.stringify(r));
      expect(r.登入後有Token).toBe(true);
    });
  }
});
