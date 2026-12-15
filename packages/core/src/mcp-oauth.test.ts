// MCP 伺服器的登入（OAuth，09 §13）：真的 Mastra（MCPOAuthClientProvider＋等瀏覽器回來的伺服器）＋本機假的 OAuth＋MCP 伺服器
// 瀏覽器用程式模擬；不連外、不呼叫 LLM
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpServerConfig, McpStatus } from '@projecta/shared';
import { McpManager, type McpToolEnv } from './mcp.js';
import { startFakeOAuthMcp, type FakeOAuthMcp } from './testing/fake-oauth-mcp.js';

let fake: FakeOAuthMcp;
beforeAll(async () => {
  fake = await startFakeOAuthMcp({ tokenLifeMs: 2000 });
});
afterAll(async () => {
  await fake.close();
});

const env: McpToolEnv = {
  signal: new AbortController().signal,
  track: (_id, p) => p,
};
type Exec = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
const textOf = (r: unknown) => (r as { content?: { text?: string }[] })?.content?.[0]?.text;

function setup() {
  const statuses: McpStatus[] = [];
  const saved: { serverId: string; profileId: string; data: Record<string, string> }[] = [];
  const opened: string[] = [];
  const mgr = new McpManager((s) => statuses.push(s), {
    save: async (serverId, profileId, data) => void saved.push({ serverId, profileId, data }),
    open: async (url) => {
      opened.push(url);
      await fake.browse(url);
    },
  });
  const last = (profileId: string) => statuses.filter((s) => s.profileId === profileId).at(-1);
  const until = async (f: () => boolean, ms = 20_000) => {
    for (let t = 0; t < ms && !f(); t += 50) await new Promise((r) => setTimeout(r, 50));
  };
  return { mgr, statuses, saved, opened, last, until };
}
const server = (
  profiles: Record<string, Record<string, string>>,
  clientId: string | undefined = 'test-client',
): McpServerConfig => ({
  id: 'mcp-o',
  name: 'Notion',
  type: 'url',
  url: fake.url,
  permissions: { '*': 'allow' },
  oauth: { ...(clientId ? { clientId } : {}), profiles },
});

describe('MCP 伺服器的登入（OAuth）', { timeout: 60_000 }, () => {
  const t = setup();
  let savedWork: Record<string, string> = {};

  it('沒登入：每個個人檔案各自是「需要登入」；一般連線不會開瀏覽器', async () => {
    t.mgr.configure([server({ work: {}, home: {} })]);
    await t.until(() => t.last('work')?.state === 'needsLogin' && t.last('home')?.state === 'needsLogin');
    expect(t.last('work')?.state).toBe('needsLogin');
    expect(t.last('home')?.state).toBe('needsLogin');
    expect(t.opened).toEqual([]);
    expect(Object.keys(await t.mgr.toolsFor(['mcp-o'], env, 'work'))).toEqual([]);
  });

  it('在「工作」登入：開一次瀏覽器 → 已連線、顯示帳號、登入資料交給 Main；「私人」不受影響', async () => {
    t.mgr.login('mcp-o', 'work');
    await t.until(() => t.last('work')?.state === 'connected');
    expect(t.last('work')).toMatchObject({
      state: 'connected',
      toolCount: 1,
      account: expect.stringMatching(/@example\.com$/),
    });
    expect(t.opened).toHaveLength(1);
    expect(t.last('home')?.state).toBe('needsLogin');
    await t.until(() => t.saved.some((x) => x.profileId === 'work' && 'tokens' in x.data));
    savedWork = t.saved.filter((x) => x.profileId === 'work').at(-1)!.data;
    expect(Object.keys(savedWork)).toContain('tokens');
    // 「私人」只會存到找登入伺服器的資料（不是機密），不會有 Token
    expect(t.saved.filter((x) => x.profileId === 'home').some((x) => 'tokens' in x.data)).toBe(false);
    // 這次回答的工具：「工作」有，「私人」沒有
    const tools = await t.mgr.toolsFor(['mcp-o'], env, 'work');
    expect(Object.keys(tools)).toEqual(['notion_whoami']);
    expect(Object.keys(await t.mgr.toolsFor(['mcp-o'], env, 'home'))).toEqual([]);
  });

  it('Token 過期：Mastra 自己更新，工具照常可用，新的登入資料交給 Main', async () => {
    const before = fake.seen.token.filter((g) => g === 'refresh_token').length;
    const n = t.saved.length;
    await new Promise((r) => setTimeout(r, 2500));
    const tool = (await t.mgr.toolsFor(['mcp-o'], env, 'work')).notion_whoami as Exec;
    const r = await tool.execute({}, { agent: { toolCallId: 'c1' } });
    expect(textOf(r)).toMatch(/@example\.com$/);
    expect(fake.seen.token.filter((g) => g === 'refresh_token').length).toBeGreaterThan(before);
    await t.until(() => t.saved.length > n);
    expect(t.saved.length).toBeGreaterThan(n);
    savedWork = t.saved.filter((x) => x.profileId === 'work').at(-1)!.data;
  });

  it('Main 重送同樣的設定（例如改了權限）：不用重新連線，還是登入的', async () => {
    const n = t.statuses.length;
    t.mgr.configure([server({ work: {}, home: {} })]);
    await new Promise((r) => setTimeout(r, 300));
    expect(t.statuses.slice(n).filter((s) => s.profileId === 'work')).toEqual([]);
    expect(t.last('work')?.state).toBe('connected');
  });

  it('登出：回到「需要登入」，不開瀏覽器；交給 Main 保存的資料裡沒有 Token（Mastra 的 clear）', async () => {
    const opened = t.opened.length;
    await t.mgr.logout('mcp-o', 'work');
    await t.until(() => t.last('work')?.state === 'needsLogin');
    expect(t.last('work')?.state).toBe('needsLogin');
    expect(t.opened.length).toBe(opened);
    const kept = t.saved.filter((x) => x.profileId === 'work').at(-1)!.data;
    expect(Object.keys(kept).some((k) => k.startsWith('tokens'))).toBe(false);
    await t.mgr.closeAll();
  });

  it('重開 App：用 Main 存的登入資料，不用再登入', async () => {
    const r = setup();
    r.mgr.configure([server({ work: savedWork })]);
    await r.until(() => r.last('work')?.state === 'connected');
    expect(r.last('work')?.state).toBe('connected');
    expect(r.opened).toEqual([]);
    await r.mgr.closeAll();
  });

  it('改了用戶端 ID（或網址、用戶端密鑰）：不沿用記憶體裡的登入，回到「需要登入」（07 §7.2，2026-12-11）', async () => {
    const r = setup();
    r.mgr.configure([server({ work: savedWork })]);
    await r.until(() => r.last('work')?.state === 'connected');
    expect(r.last('work')?.state).toBe('connected');
    // Main 改了設定、清掉登入資料後重送
    r.mgr.configure([server({ work: {} }, 'other-client')]);
    await r.until(() => r.last('work')?.state === 'needsLogin');
    expect(r.last('work')?.state).toBe('needsLogin');
    expect(Object.keys(await r.mgr.toolsFor(['mcp-o'], env, 'work'))).toEqual([]);
    expect(r.opened).toEqual([]);
    await r.mgr.closeAll();
  });

  it('取消登入：回到「需要登入」，可以再登入', async () => {
    const r = setup();
    // 這次瀏覽器「沒有登入」（使用者關掉了）
    const mgr = new McpManager((s) => r.statuses.push(s), { save: async () => {}, open: async () => {} });
    mgr.configure([server({ work: {} })]);
    await r.until(() => r.last('work')?.state === 'needsLogin');
    mgr.login('mcp-o', 'work');
    await r.until(() => !!r.last('work')?.loggingIn);
    expect(r.last('work')?.loggingIn).toBe(true);
    await mgr.cancelLogin('mcp-o', 'work');
    await r.until(() => r.last('work')?.state === 'needsLogin' && !r.last('work')?.loggingIn);
    expect(r.last('work')).toMatchObject({ state: 'needsLogin' });
    expect(r.last('work')?.loggingIn).toBeFalsy();
    expect(r.last('work')?.error).toBeUndefined();
    await mgr.closeAll();
  });

  it('等瀏覽器太久：回到「需要登入」，不顯示錯誤', async () => {
    const r = setup();
    // 瀏覽器一直沒登入；等 500 毫秒就算太久
    const mgr = new McpManager(
      (s) => r.statuses.push(s),
      { save: async () => {}, open: async () => {} },
      undefined,
      500,
    );
    mgr.configure([server({ work: {} })]);
    await r.until(() => r.last('work')?.state === 'needsLogin');
    mgr.login('mcp-o', 'work');
    await r.until(() => !!r.last('work')?.loggingIn);
    expect(r.last('work')?.loggingIn).toBe(true);
    await r.until(() => !r.last('work')?.loggingIn, 5000);
    expect(r.last('work')).toMatchObject({ state: 'needsLogin' });
    expect(r.last('work')?.loggingIn).toBeFalsy();
    expect(r.last('work')?.error).toBeUndefined();
    await mgr.closeAll();
  });

  it('沒填用戶端 ID、伺服器不支援動態註冊：登入失敗，說要填用戶端 ID', async () => {
    const r = setup();
    r.mgr.configure([server({ work: {} }, '')]);
    await r.until(() => r.last('work')?.state === 'needsLogin');
    r.mgr.login('mcp-o', 'work');
    await r.until(() => !!r.last('work')?.error && !r.last('work')?.loggingIn);
    expect(r.last('work')).toMatchObject({
      state: 'needsLogin',
      error: '這個伺服器不支援自動註冊：請在進階設定填用戶端 ID',
    });
    expect(r.opened).toEqual([]);
    await r.mgr.closeAll();
  });
});

describe('動態註冊（沒填用戶端 ID，09 §13）', { timeout: 60_000 }, () => {
  it('伺服器支援動態註冊：直接登入；註冊資料跟登入資料一起交給 Main；重開不重新註冊', async () => {
    const dyn = await startFakeOAuthMcp({ dynamicRegistration: true });
    const cfg = (profiles: Record<string, Record<string, string>>): McpServerConfig => ({
      id: 'mcp-d',
      name: 'Linear',
      type: 'url',
      url: dyn.url,
      permissions: { '*': 'allow' },
      oauth: { profiles },
    });
    try {
      const r = setup();
      const mgr = new McpManager((x) => r.statuses.push(x), {
        save: async (serverId, profileId, data) => void r.saved.push({ serverId, profileId, data }),
        open: async (url) => {
          r.opened.push(url);
          await dyn.browse(url);
        },
      });
      mgr.configure([cfg({ work: {} })]);
      await r.until(() => r.last('work')?.state === 'needsLogin');
      mgr.login('mcp-d', 'work');
      await r.until(() => r.last('work')?.state === 'connected');
      expect(r.last('work')).toMatchObject({ state: 'connected', toolCount: 1 });
      expect(dyn.seen.register).toHaveLength(1);
      await r.until(() => r.saved.some((x) => 'client_info' in x.data && 'tokens' in x.data));
      const data = r.saved.filter((x) => 'tokens' in x.data).at(-1)!.data;
      expect(JSON.parse(data.client_info!)).toMatchObject({ client_id: 'dyn-1' });
      await mgr.closeAll();
      // 重開：同一份資料 → 直接連上，不重新註冊、不開瀏覽器
      const r2 = setup();
      const mgr2 = new McpManager((x) => r2.statuses.push(x), {
        save: async () => {},
        open: async (u) => void r2.opened.push(u),
      });
      mgr2.configure([cfg({ work: data })]);
      await r2.until(() => r2.last('work')?.state === 'connected');
      expect(r2.last('work')?.state).toBe('connected');
      expect(dyn.seen.register).toHaveLength(1);
      expect(r2.opened).toEqual([]);
      await mgr2.closeAll();
    } finally {
      await dyn.close();
    }
  });
});

describe('用戶端密鑰（像 Google：換 Token 一定要帶，2026-12-08）', { timeout: 60_000 }, () => {
  let g: FakeOAuthMcp;
  beforeAll(async () => {
    g = await startFakeOAuthMcp({ clientId: 'g-client', clientSecret: 'g-secret' });
  });
  afterAll(async () => {
    await g.close();
  });
  const cfg = (clientSecret?: string): McpServerConfig => ({
    id: 'mcp-g',
    name: 'Google',
    type: 'url',
    url: g.url,
    permissions: { '*': 'allow' },
    oauth: { clientId: 'g-client', ...(clientSecret ? { clientSecret } : {}), profiles: { work: {} } },
  });
  const run = async (clientSecret?: string) => {
    const statuses: McpStatus[] = [];
    const mgr = new McpManager((s) => statuses.push(s), { save: async () => {}, open: (u) => g.browse(u) });
    const last = () => statuses.filter((s) => s.profileId === 'work').at(-1);
    mgr.configure([cfg(clientSecret)]);
    for (let i = 0; i < 400 && last()?.state !== 'needsLogin'; i++) await new Promise((r) => setTimeout(r, 50));
    mgr.login('mcp-g', 'work');
    for (
      let i = 0;
      i < 400 && !(last()?.state === 'connected' || (last()?.state !== 'connecting' && !last()?.loggingIn && i > 20));
      i++
    )
      await new Promise((r) => setTimeout(r, 50));
    const out = { state: last()?.state, tools: Object.keys(await mgr.toolsFor(['mcp-g'], env, 'work')) };
    await mgr.closeAll();
    return out;
  };

  it('有填用戶端密鑰：登入成功、工具拿得到', async () => {
    const r = await run('g-secret');
    expect(r.state).toBe('connected');
    expect(r.tools.length).toBeGreaterThan(0);
  });

  it('沒填：換 Token 失敗，不會連上', async () => {
    const r = await run();
    expect(r.state).not.toBe('connected');
    expect(r.tools).toEqual([]);
  });
});

describe('沒登入也能連線的伺服器（像 Google，技術驗證 44）', { timeout: 60_000 }, () => {
  for (const kind of [401, 403] as const) {
    it(`沒 Token 是「需要登入」、不給工具；按登入開瀏覽器、拿到 Token 後用登入的身分執行（執行工具回 ${kind}）`, async () => {
      const g = await startFakeOAuthMcp({ openDiscovery: kind });
      const statuses: McpStatus[] = [];
      const opened: string[] = [];
      const mgr = new McpManager((s) => statuses.push(s), {
        save: async () => {},
        open: async (u) => {
          opened.push(u);
          await g.browse(u);
        },
      });
      const last = () => statuses.filter((s) => s.profileId === 'work').at(-1);
      mgr.configure([
        {
          id: 'mcp-g',
          name: 'Google',
          type: 'url',
          url: g.url,
          permissions: { '*': 'allow' },
          oauth: { clientId: g.clientId, profiles: { work: {} } },
        },
      ]);
      for (let i = 0; i < 400 && last()?.state !== 'needsLogin'; i++) await new Promise((r) => setTimeout(r, 50));
      expect(last()?.state).toBe('needsLogin');
      expect(Object.keys(await mgr.toolsFor(['mcp-g'], env, 'work'))).toEqual([]);
      expect(mgr.listTools('mcp-g').length).toBeGreaterThan(0);

      mgr.login('mcp-g', 'work');
      for (let i = 0; i < 400 && last()?.state !== 'connected'; i++) await new Promise((r) => setTimeout(r, 50));
      expect(last()?.state).toBe('connected');
      expect(opened.length).toBe(1);
      const tools = (await mgr.toolsFor(['mcp-g'], env, 'work')) as Record<
        string,
        { execute: (i: unknown, c: unknown) => Promise<unknown> }
      >;
      const r = await Object.values(tools)[0]!.execute({}, { agent: { toolCallId: 'c1' } });
      expect(JSON.stringify(r)).toContain('user1@example.com');
      expect(g.seen.calls).toEqual(['auth']);
      await mgr.closeAll();
      await g.close();
    });
  }

  it('按登入後在瀏覽器取消：回到「需要登入」，不是錯誤（2026-12-08：原本用連上就算登入的判斷）', async () => {
    const g = await startFakeOAuthMcp({ openDiscovery: 401 });
    const statuses: McpStatus[] = [];
    let opened = 0;
    const mgr = new McpManager((s) => statuses.push(s), { save: async () => {}, open: async () => void opened++ });
    const last = () => statuses.filter((s) => s.profileId === 'work').at(-1);
    mgr.configure([
      {
        id: 'mcp-g',
        name: 'Google',
        type: 'url',
        url: g.url,
        permissions: { '*': 'allow' },
        oauth: { clientId: g.clientId, profiles: { work: {} } },
      },
    ]);
    for (let i = 0; i < 400 && last()?.state !== 'needsLogin'; i++) await new Promise((r) => setTimeout(r, 50));
    mgr.login('mcp-g', 'work');
    for (let i = 0; i < 400 && !opened; i++) await new Promise((r) => setTimeout(r, 50));
    expect(opened).toBe(1);
    await mgr.cancelLogin('mcp-g', 'work');
    for (let i = 0; i < 400 && (last()?.loggingIn || last()?.state !== 'needsLogin'); i++)
      await new Promise((r) => setTimeout(r, 50));
    expect(last()).toMatchObject({ state: 'needsLogin' });
    expect(last()?.error).toBeUndefined();
    await mgr.closeAll();
    await g.close();
  });
});

describe('只能從 401 找到登入伺服器（固定網址都是 404）', { timeout: 60_000 }, () => {
  it('登入 → 已連線；登出（找登入伺服器的資料也清掉）再登入 → 還是找得到', async () => {
    const h = await startFakeOAuthMcp({ headerOnlyDiscovery: true });
    const statuses: McpStatus[] = [];
    const mgr = new McpManager((s) => statuses.push(s), { save: async () => {}, open: (url) => h.browse(url) });
    const last = () => statuses.filter((s) => s.profileId === 'work').at(-1);
    const until = async (f: () => boolean) => {
      for (let i = 0; i < 400 && !f(); i++) await new Promise((r) => setTimeout(r, 50));
    };
    mgr.configure([
      {
        id: 'mcp-h',
        name: 'Notion',
        type: 'url',
        url: h.url,
        permissions: { '*': 'allow' },
        oauth: { clientId: h.clientId, profiles: { work: {} } },
      },
    ]);
    await until(() => last()?.state === 'needsLogin');
    expect(last()?.state).toBe('needsLogin');
    for (const round of [1, 2]) {
      mgr.login('mcp-h', 'work');
      await until(() => last()?.state === 'connected' || !!last()?.error);
      expect(last(), `第 ${round} 次登入`).toMatchObject({ state: 'connected' });
      await mgr.logout('mcp-h', 'work');
      await until(() => last()?.state === 'needsLogin');
      expect(last()?.state).toBe('needsLogin');
    }
    await mgr.closeAll();
    await h.close();
  });
});
