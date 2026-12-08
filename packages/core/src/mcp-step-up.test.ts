// MCP 伺服器的登入過期、要重新驗證身分（技術驗證 40、UI-14）：真的 Mastra＋本機假的 OAuth＋MCP 伺服器
// 伺服器不給 refresh token（像要求 passkey／MFA 的機密伺服器），Token 很快過期。不連外、不呼叫 LLM
// 確認機制用假的：記下要求、回設定好的回覆（null = 暫停）；Mastra 接回時會從頭再執行一次工具，這裡也照做
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpServerConfig, McpStatus } from '@projecta/shared';
import { PAUSED, type ConfirmRequest, type Reply } from '@projecta/tools';
import { McpManager, type McpToolEnv } from './mcp.js';
import { startFakeOAuthMcp, type FakeOAuthMcp } from './testing/fake-oauth-mcp.js';

const LIFE = 1500;
let fake: FakeOAuthMcp;
beforeAll(async () => {
  fake = await startFakeOAuthMcp({ tokenLifeMs: LIFE, noRefresh: true, scopeTool: true });
});
afterAll(async () => {
  await fake.close();
});

type Exec = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
const textOf = (r: unknown) => (r as { content?: { text?: string }[] })?.content?.[0]?.text;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const statuses: McpStatus[] = [];
const opened: string[] = [];
const mgr = new McpManager((s) => statuses.push(s), {
  save: async () => {},
  open: async (url) => {
    opened.push(url);
    await fake.browse(url);
  },
});
afterAll(async () => {
  await mgr.closeAll();
});
const last = () => statuses.filter((s) => s.profileId === 'work').at(-1);
const until = async (f: () => boolean, ms = 20_000) => {
  for (let t = 0; t < ms && !f(); t += 50) await sleep(50);
};
const server = (permission: 'allow' | 'ask' = 'allow'): McpServerConfig => ({
  id: 'hr',
  name: 'HR',
  type: 'url',
  url: fake.url,
  permissions: { '*': permission },
  oauth: { clientId: fake.clientId, profiles: { work: {} } },
});

/** 確認機制：每種等級回設定好的回覆；記下問過的 */
function envOf(replies: Partial<Record<ConfirmRequest['level'], Reply | null>>) {
  const asked: ConfirmRequest[] = [];
  const env: McpToolEnv = {
    signal: new AbortController().signal,
    confirm: async (_ctx, req) => {
      asked.push(req);
      if (req.level === 'safe') return { decision: 'allow' };
      return req.level in replies ? (replies[req.level] ?? null) : { decision: 'allow' };
    },
    track: (_id, p) => p,
  };
  return { env, asked };
}
const call = (env: McpToolEnv, tool: string) => {
  const t = (mgr.toolsFor(['hr'], env, 'work') as Record<string, Exec>)[tool];
  return t ? t.execute({}, { agent: { toolCallId: 'c1' } }) : Promise.resolve('沒有工具');
};
async function loginNow() {
  mgr.login('hr', 'work');
  await until(() => last()?.state === 'connected' && !last()?.loggingIn);
}

describe('MCP 登入過期 → 需要驗證身分', { timeout: 60_000 }, () => {
  it('過期後呼叫：重新連線變成「需要登入」、跳驗證身分的卡（暫停）；工具還在', async () => {
    mgr.configure([server()]);
    await until(() => last()?.state === 'needsLogin');
    await loginNow();
    expect(textOf(await call(envOf({}).env, 'hr_whoami'))).toMatch(/@example\.com$/);
    await sleep(LIFE + 300);
    const before = opened.length;
    const { env, asked } = envOf({ login: null });
    expect(await call(env, 'hr_whoami')).toBe(PAUSED);
    expect(asked.at(-1)).toMatchObject({
      level: 'login',
      reason: 'HR 需要重新驗證身分',
      login: { serverId: 'hr', profileId: 'work', server: 'HR' },
    });
    expect(last()?.state).toBe('needsLogin');
    // 過期時狀態也帶工具前綴：畫面靠它把 hr_whoami 顯示成「whoami · HR · MCP」
    expect(last()?.prefix).toBe('hr');
    // 不會自己開瀏覽器（要使用者按卡片上的按鈕）
    expect(opened.length).toBe(before);
    // 暫停的回答接回時（取消也是）工具要還在
    expect(Object.keys(mgr.toolsFor(['hr'], env, 'work'))).toContain('hr_whoami');
  });

  it('取消：回「沒有驗證身分」，不執行', async () => {
    const { env } = envOf({ login: { decision: 'deny' } });
    expect(await call(env, 'hr_whoami')).toEqual({ error: '使用者沒有驗證身分，這一步沒有執行' });
  });

  it('登入後接回：再執行一次就成功，不再跳卡', async () => {
    await loginNow();
    const { env, asked } = envOf({ login: { decision: 'allow' } });
    expect(textOf(await call(env, 'hr_whoami'))).toMatch(/@example\.com$/);
    expect(asked.filter((r) => r.level === 'login')).toEqual([]);
  });

  it('權限不夠（403 insufficient_scope，同一個伺服器的設計 1）：不跳卡，照一般錯誤回給模型', async () => {
    const { env, asked } = envOf({ login: null });
    const r = (await call(env, 'hr_admin')) as { error?: string };
    expect(r.error).toMatch(/^執行失敗/);
    expect(asked.filter((x) => x.level === 'login')).toEqual([]);
    await until(() => last()?.state === 'connected');
    expect(last()?.state).toBe('connected');
  });

  it('「詢問」的工具：先確認、執行時過期再驗證身分（同一次呼叫兩張卡）', async () => {
    mgr.configure([server('ask')]);
    await until(() => last()?.state === 'connected');
    await sleep(LIFE + 300);
    const { env, asked } = envOf({ login: null });
    expect(await call(env, 'hr_whoami')).toBe(PAUSED);
    expect(asked.map((r) => r.level)).toEqual(['confirm', 'login']);
  });

  it('登出：不留舊的工具（不是過期）', async () => {
    await mgr.logout('hr', 'work');
    await until(() => last()?.state === 'needsLogin');
    expect(Object.keys(mgr.toolsFor(['hr'], envOf({}).env, 'work'))).toEqual([]);
  });
});
