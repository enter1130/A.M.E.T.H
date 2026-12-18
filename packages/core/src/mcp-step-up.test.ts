// MCP 伺服器的登入過期、要重新登入（技術驗證 40、UI-14）：真的 Mastra＋本機假的 OAuth＋MCP 伺服器
// 伺服器不給 refresh token（像要求 passkey／MFA 的機密伺服器），Token 很快過期。不連外、不呼叫 LLM
// Mastra 的 ctx 用假的：記下暫停時存的卡；接回時帶使用者的回覆和那張卡（Mastra 接回時會從頭再執行一次工具，這裡也照做）
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { McpServerConfig, McpStatus } from '@projecta/shared';
import type { CardRequest, Reply } from '@projecta/tools';
import { McpManager, type McpToolEnv } from './mcp.js';
import { startFakeOAuthMcp, type FakeOAuthMcp } from './testing/fake-oauth-mcp.js';
import { until } from './testing/kit.js';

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
/** 等登入過期（真的時間：假伺服器的 Token 只給 LIFE 毫秒） */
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
const server = (permission: 'allow' | 'ask' = 'allow'): McpServerConfig => ({
  id: 'hr',
  name: 'HR',
  prefix: 'hr',
  type: 'url',
  url: fake.url,
  permissions: { '*': permission },
  profiles: { work: {} },
  oauth: { clientId: fake.clientId },
});

const env: McpToolEnv = { signal: new AbortController().signal, track: (_id, p) => p };
/** 第一次過期時 suspend 實際存下的卡（接回時 Mastra 原樣當 suspendPayload 給回來；全面檢查 06-34） */
let parked: CardRequest;
/** 呼叫工具。login：接回「登入」的卡時使用者的回覆（沒有＝第一次執行）；asked：這次暫停時存的卡 */
const call = async (tool: string, login?: Reply) => {
  const asked: CardRequest[] = [];
  const t = ((await mgr.toolsFor(['hr'], env, 'work')) as Record<string, Exec>)[tool];
  const r = t
    ? await t.execute(
        {},
        {
          agent: {
            toolCallId: 'c1',
            ...(login ? { resumeData: login, suspendPayload: parked } : {}),
            suspend: async (p: CardRequest) => void asked.push(p),
          },
        },
      )
    : '沒有工具';
  return { r, asked };
};
async function loginNow() {
  mgr.login('hr', 'work');
  await until(() => last()?.state === 'connected' && !last()?.loggingIn, '登入中');
}

describe('MCP 登入過期 → 需要登入', () => {
  it('過期後呼叫：重新連線變成「需要登入」、跳登入的卡（暫停）；工具還在', async () => {
    mgr.configure([server()]);
    await until(() => last()?.state === 'needsLogin', '要登入');
    await loginNow();
    expect(textOf((await call('hr_whoami')).r)).toMatch(/@example\.com$/);
    await sleep(LIFE + 300);
    const before = opened.length;
    const { r, asked } = await call('hr_whoami');
    // 卡片跳了，這次回答暫停（工具沒有結果）
    expect(r).toBeUndefined();
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({
      level: 'login',
      reason: 'HR 需要重新登入',
      login: { serverId: 'hr', profileId: 'work', server: 'HR' },
    });
    parked = asked[0]!;
    expect(last()?.state).toBe('needsLogin');
    // 不會自己開瀏覽器（要使用者按卡片上的按鈕）
    expect(opened.length).toBe(before);
    // 暫停的回答接回時（取消也是）工具要還在
    expect(Object.keys(await mgr.toolsFor(['hr'], env, 'work'))).toContain('hr_whoami');
  });

  it('取消：回「沒有登入」，不執行', async () => {
    const { r, asked } = await call('hr_whoami', { decision: 'deny' });
    expect(r).toBe('使用者沒有登入，這一步沒有執行');
    expect(asked).toEqual([]);
  });

  it('登入後接回：再執行一次就成功，不再跳卡', async () => {
    await loginNow();
    const { r, asked } = await call('hr_whoami', { decision: 'allow' });
    expect(textOf(r)).toMatch(/@example\.com$/);
    expect(asked).toEqual([]);
  });

  it('權限不夠（403 insufficient_scope，同一個伺服器的設計 1）：不跳卡，照一般錯誤回給模型', async () => {
    await expect(call('hr_admin')).rejects.toThrow(/^執行失敗/);
    await until(() => last()?.state === 'connected', '連上');
    expect(last()?.state).toBe('connected');
  });

  it('「詢問」的工具：執行前先確認（Mastra 那一層問）、執行時過期再跳登入的卡', async () => {
    mgr.configure([server('ask')]);
    await until(() => last()?.state === 'connected', '連上');
    expect(mgr.ask('work')('hr_whoami', {})).toEqual({
      level: 'confirm',
      reason: 'HR：whoami',
      allowKey: 'mcp:hr/whoami',
    });
    await sleep(LIFE + 300);
    const { r, asked } = await call('hr_whoami');
    expect(r).toBeUndefined();
    expect(asked.map((c) => c.level)).toEqual(['login']);
  });

  it('登出：不留舊的工具（不是過期）', async () => {
    await mgr.logout('hr', 'work');
    await until(() => last()?.state === 'needsLogin', '要登入');
    expect(Object.keys(await mgr.toolsFor(['hr'], env, 'work'))).toEqual([]);
  });
});
