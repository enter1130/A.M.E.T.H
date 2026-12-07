// 技術驗證 40 第 1 部分（二）：機密的工具放在另一個 MCP 伺服器（一開始就要 secret、過期就要重新登入）
// 只用 Mastra 原生的：MCPOAuthClientProvider、MCPClient.authenticate()、getServerAuthState()
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/40-mcp-step-up/vitest.config.ts split
import fs from 'node:fs';
import { MCPClient, MCPOAuthClientProvider, type OAuthStorage } from '@mastra/mcp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakeStepUp, type FakeStepUp } from './fake-step-up.js';

const OUT = 'spikes/40-mcp-step-up/out-split.json';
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
const redirects: { scope: string | null; when: string }[] = [];
let browse = false;
let step = '';
const REDIRECT = 'http://127.0.0.1:33520/oauth/callback';
const P = 'hrsecret';

beforeAll(async () => {
  fake = await startFakeStepUp({ secretLifeMs: 3_000 });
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
    storage: new MemStorage(),
    onRedirectToAuthorization: async (url: URL) => {
      redirects.push({ scope: url.searchParams.get('scope'), when: step });
      if (browse) await fake.browse(url.href);
    },
  });
  client = new MCPClient({
    id: `s40s-${Date.now()}`,
    servers: { [P]: { url: new URL(fake.secretUrl), authProvider: provider } as never },
  });
});
afterAll(async () => {
  await client?.disconnect().catch(() => {});
  await fake?.close();
});

type Exec = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
async function call(name: string) {
  const { toolsets, errors } = await client.listToolsetsWithErrors();
  const tools = (toolsets as Record<string, Record<string, Exec>>)[P] ?? {};
  const key = Object.keys(tools).find((k) => k.endsWith(name));
  // 錯誤只記第一行（後面是堆疊，有本機路徑）
  const first = Object.fromEntries(Object.entries(errors ?? {}).map(([k, v]) => [k, String(v).split('\n')[0]]));
  if (!key) return { error: `沒有工具 ${name}`, listErrors: first };
  try {
    return { result: await tools[key]!.execute({}, {}) };
  } catch (e) {
    return { thrown: String((e as Error)?.message ?? e), name: (e as Error)?.constructor?.name };
  }
}
const snap = (label: string, extra: Record<string, unknown> = {}) => {
  out[label] = {
    ...extra,
    authState: client.getServerAuthState(P),
    redirects: [...redirects],
    authorize: [...fake.seen.authorize],
    token: [...fake.seen.token],
    mcp: fake.seen.mcp.slice(-5),
  };
  console.log(label, JSON.stringify(out[label], null, 1));
};

describe('技術驗證 40：機密工具另一個伺服器', { timeout: 60_000 }, () => {
  it('A 沒登入：連線時是不是「需要登入」、不開瀏覽器', async () => {
    step = 'A';
    snap('A 沒登入', await call('salary'));
  });

  it('B 登入（authenticate）：要 secret、做第二步驗證', async () => {
    step = 'B';
    browse = true;
    await client.authenticate(P, { timeoutMs: 10_000 });
    browse = false;
    snap('B 登入');
    expect(fake.seen.authorize.at(-1)).toEqual({ scope: 'secret', mfa: true });
  });

  it('C 查薪資', async () => {
    step = 'C';
    snap('C 查薪資', await call('salary'));
  });

  it('D 過期後（3 秒）查薪資：原生回什麼、狀態是不是「需要登入」', async () => {
    await new Promise((r) => setTimeout(r, 3_500));
    step = 'D';
    snap('D 過期後查薪資', await call('salary'));
  });

  it('E 再登入（authenticate）→ 查薪資', async () => {
    step = 'E';
    browse = true;
    let err: string | undefined;
    await client.authenticate(P, { timeoutMs: 10_000 }).catch((e) => (err = String(e?.message ?? e)));
    browse = false;
    snap('E 再登入', { err });
    snap('E2 查薪資', await call('salary'));
  });

  it('F 先斷線（disconnect）再登入（authenticate）→ 查薪資', async () => {
    step = 'F';
    await client.disconnect();
    snap('F 斷線後', await call('salary'));
    browse = true;
    let err: string | undefined;
    await client.authenticate(P, { timeoutMs: 10_000 }).catch((e) => (err = String(e?.message ?? e)));
    browse = false;
    snap('F2 再登入', { err });
    snap('F3 查薪資', await call('salary'));
  });
});
