// 技術驗證 40 第 1 部分：Mastra 原生的 MCPClient（App 用的同一個）遇到「這個工具要機密權限」時怎麼做（2026-12-07）
// 只用原生的：MCPOAuthClientProvider、MCPClient.authenticate()、getServerAuthState()；伺服器用官方套件的 requireScopes
// 不連外、不呼叫 LLM。執行：PowerShell，專案根目錄 npx vitest run -c spikes/40-mcp-step-up/vitest.config.ts native
import fs from 'node:fs';
import { MCPClient, MCPOAuthClientProvider, type OAuthStorage } from '@mastra/mcp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakeStepUp, type FakeStepUp } from './fake-step-up.js';

const OUT = 'spikes/40-mcp-step-up/out-native.json';
const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync(OUT, JSON.stringify(out, null, 2)));

class MemStorage implements OAuthStorage {
  data = new Map<string, string>();
  async get(k: string) {
    return this.data.get(k);
  }
  async set(k: string, v: string) {
    this.data.set(k, v);
  }
  async delete(k: string) {
    this.data.delete(k);
  }
}

let fake: FakeStepUp;
let client: MCPClient;
/** 登入網址（provider 的 onRedirectToAuthorization 收到的）；browse 打開時才模擬使用者登入 */
const redirects: { scope: string | null; when: string }[] = [];
let browse = false;
let step = '';
const REDIRECT = 'http://127.0.0.1:33519/oauth/callback';
const P = 'hr';

beforeAll(async () => {
  fake = await startFakeStepUp({ secretLifeMs: 3_000 });
  const storage = new MemStorage();
  const provider = new MCPOAuthClientProvider({
    redirectUrl: REDIRECT,
    clientMetadata: {
      redirect_uris: [REDIRECT],
      client_name: 's40',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    clientInformation: { client_id: fake.clientId },
    storage,
    onRedirectToAuthorization: async (url: URL) => {
      redirects.push({ scope: url.searchParams.get('scope'), when: step });
      if (browse) await fake.browse(url.href);
    },
  });
  client = new MCPClient({ id: `s40-${Date.now()}`, servers: { [P]: { url: new URL(fake.url), authProvider: provider } as never } });
});
afterAll(async () => {
  await client?.disconnect().catch(() => {});
  await fake?.close();
});

type Exec = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
async function call(name: string) {
  const { toolsets } = await client.listToolsetsWithErrors();
  const tools = (toolsets as Record<string, Record<string, Exec>>)[P] ?? {};
  const key = Object.keys(tools).find((k) => k.endsWith(name));
  if (!key) return { error: `沒有工具 ${name}（有：${Object.keys(tools).join(', ')}）` };
  const t = Date.now();
  try {
    return { result: await tools[key]!.execute({}, {}), ms: Date.now() - t };
  } catch (e) {
    return { thrown: String((e as Error)?.message ?? e), name: (e as Error)?.constructor?.name, ms: Date.now() - t };
  }
}
const snap = (label: string, extra: Record<string, unknown> = {}) => {
  out[label] = {
    ...extra,
    authState: client.getServerAuthState(P),
    redirects: [...redirects],
    authorize: [...fake.seen.authorize],
    token: [...fake.seen.token],
    mcp: fake.seen.mcp.slice(-6),
  };
  console.log(label, JSON.stringify(out[label], null, 1));
};

describe('技術驗證 40 第 1 部分：原生的 MCPClient 遇到機密權限', { timeout: 60_000 }, () => {
  it('A 第一次登入（authenticate）：要哪些權限', async () => {
    step = 'A';
    browse = true;
    await client.authenticate(P, { timeoutMs: 10_000 });
    snap('A 登入');
    expect(fake.seen.authorize.length).toBe(1);
  });

  it('B 一般權限的工具', async () => {
    step = 'B';
    snap('B 查公告', await call('announcements'));
  });

  it('C 機密的工具（不開瀏覽器：看原生做了什麼）', async () => {
    step = 'C';
    browse = false;
    snap('C 查薪資', await call('salary'));
  });

  it('D 再跑一次 authenticate（開瀏覽器）：能不能拿到機密權限', async () => {
    step = 'D';
    browse = true;
    const t = Date.now();
    let err: string | undefined;
    await client.authenticate(P, { timeoutMs: 8_000 }).catch((e) => (err = String(e?.message ?? e)));
    snap('D authenticate', { ms: Date.now() - t, err });
  });

  it('E 機密的工具（D 之後）', async () => {
    step = 'E';
    snap('E 查薪資', await call('salary'));
  });

  it('F 在呼叫工具時直接開瀏覽器（登入網址一來就模擬使用者登入）', async () => {
    step = 'F';
    browse = true;
    snap('F 查薪資', await call('salary'));
  });

  it('G 機密權限過期後（3 秒）', async () => {
    await new Promise((r) => setTimeout(r, 3_500));
    step = 'G';
    browse = false;
    snap('G 過期後查薪資', await call('salary'));
    step = 'G2';
    snap('G2 過期後查公告', await call('announcements'));
  });
});
