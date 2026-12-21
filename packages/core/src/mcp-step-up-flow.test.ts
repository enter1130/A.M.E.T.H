// 需要登入（UI-14、技術驗證 40）整條走過：真的 Mastra＋LibSQL＋McpManager，本機假的 LLM 和 OAuth＋MCP 伺服器（不連外）
// 「詢問」的 MCP 工具：先跳確認卡 → 允許 → 執行時登入過期 → 再跳登入的卡（同一次工具呼叫暫停兩次）。
// 接回時 Mastra 給的 suspendPayload 要分得出是哪一張卡：取消登入要回「沒有登入」，不能當成拒絕了確認卡
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentChatSendArgs, McpStatus } from '@projecta/shared';
import { MastraService } from './mastra-service.js';
import { McpManager } from './mcp.js';
import { startFakeOAuthMcp, type FakeOAuthMcp } from './testing/fake-oauth-mcp.js';
import { chatArgs, chatQueue, fakeLlmConfig, until } from './testing/kit.js';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/testing';

const KEY = 'stepup-key-SECRET-9c1e';
const LIFE = 1500;
let llm: FakeLlm;
let fake: FakeOAuthMcp;
let root: string;
const statuses: McpStatus[] = [];
let mgr: McpManager;

beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY, models: ['fake-model'] });
  fake = await startFakeOAuthMcp({ tokenLifeMs: LIFE, noRefresh: true });
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'stepup-'));
  mgr = new McpManager((s) => statuses.push(s), { save: async () => {}, open: (url) => fake.browse(url) });
  mgr.configure([
    {
      id: 'hr',
      name: 'HR',
      prefix: 'hr',
      type: 'url',
      url: fake.url,
      permissions: { '*': 'ask' },
      profiles: { me: {} },
      oauth: { clientId: fake.clientId },
    },
  ]);
});
afterAll(async () => {
  await mgr.closeAll();
  await fake.close();
  await llm.close();
});

const last = () => statuses.filter((s) => s.profileId === 'me').at(-1);
async function loginNow() {
  await until(() => !!last() && last()!.state !== 'connecting', 'MCP 連線結束');
  mgr.login('hr', 'me');
  await until(() => last()?.state === 'connected' && !last()?.loggingIn, '登入完成');
}

function setup() {
  const svc = new MastraService({ dataDir: path.join(root, 'data') });
  svc.mcp = mgr;
  const args = (over: Partial<AgentChatSendArgs> = {}) =>
    chatArgs(fakeLlmConfig(llm.url, KEY), path.join(root, 'app'), { maxSteps: 6, mcpServers: ['hr'], ...over });
  return { svc, args, ...chatQueue(svc, args) };
}
const CALL = `TOOLCALLS ${JSON.stringify([{ name: 'hr_whoami', args: {} }])}`;

describe('需要登入：真的 Mastra 暫停兩次、接回', () => {
  /** 送出、允許確認卡、等到登入的卡 */
  async function toLoginCard(s: ReturnType<typeof setup>) {
    await loginNow();
    // 等登入過期（真的時間：假伺服器的 Token 只給 LIFE 毫秒）
    await new Promise((x) => setTimeout(x, LIFE + 300));
    const r = s.q.send(s.args({ text: CALL }));
    await until(() => s.asks(r.runId).length === 1, '確認卡');
    expect(s.asks(r.runId)[0]?.login).toBeUndefined();
    expect(s.q.respond(r.runId, { decision: 'allow' }, s.args({ threadId: r.threadId }))).toBe(true);
    await until(() => s.asks(r.runId).length === 2, '登入的卡');
    return r;
  }

  it('允許確認 → 過期 → 登入的卡（帶伺服器）；暫停清單也有；登入後接回 → 執行成功', async () => {
    const s = setup();
    const r = await toLoginCard(s);
    const card = s.asks(r.runId)[1]!;
    expect(card).toMatchObject({
      toolName: 'hr_whoami',
      reason: 'HR 需要重新登入',
      login: { serverId: 'hr', profileId: 'me', server: 'HR' },
    });
    expect(last()?.state).toBe('needsLogin');
    await until(async () => (await s.suspended()).length, '暫停清單有這個回答');
    expect(await s.suspended()).toEqual([
      expect.objectContaining({ runId: r.runId, login: { serverId: 'hr', profileId: 'me', server: 'HR' } }),
    ]);
    await loginNow();
    expect(s.q.respond(r.runId, { decision: 'allow' }, s.args({ threadId: r.threadId }))).toBe(true);
    await s.finished(r.runId);
    const res = s.of(r.runId).find((e) => e.type === 'toolResult');
    expect(JSON.stringify(res)).toMatch(/@example\.com/);
    expect(s.of(r.runId).at(-1)).toMatchObject({ type: 'finish', reason: 'complete' });
  });

  it('登入按取消：回「沒有登入」（不是「拒絕了這個操作」）', async () => {
    const s = setup();
    const r = await toLoginCard(s);
    expect(s.q.respond(r.runId, { decision: 'deny' }, s.args({ threadId: r.threadId }))).toBe(true);
    await s.finished(r.runId);
    const res = s.of(r.runId).find((e) => e.type === 'toolResult');
    expect(JSON.stringify(res)).toContain('使用者沒有登入');
    expect(s.asks(r.runId)).toHaveLength(2);
  });
});
