// 需要驗證身分（UI-14、技術驗證 40）整條走過：真的 Mastra＋LibSQL＋McpManager，本機假的 LLM 和 OAuth＋MCP 伺服器（不連外）
// 「詢問」的 MCP 工具：先跳確認卡 → 允許 → 執行時登入過期 → 再跳驗證身分的卡（同一次工具呼叫暫停兩次）。
// 接回時 Mastra 給的 suspendPayload 要分得出是哪一張卡：取消驗證身分要回「沒有驗證身分」，不能當成拒絕了確認卡
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpStatus } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { ChatQueue } from './chat-queue.js';
import { MastraService } from './mastra-service.js';
import { McpManager } from './mcp.js';
import { startFakeOAuthMcp, type FakeOAuthMcp } from './testing/fake-oauth-mcp.js';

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
      type: 'url',
      url: fake.url,
      permissions: { '*': 'ask' },
      oauth: { clientId: fake.clientId, profiles: { me: {} } },
    },
  ]);
});
afterAll(async () => {
  await mgr.closeAll();
  await fake.close();
  await llm.close();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 20_000) => {
  for (let t = 0; t < ms && !ok(); t += 25) await sleep(25);
  return ok();
};
const last = () => statuses.filter((s) => s.profileId === 'me').at(-1);
async function loginNow() {
  await until(() => !!last() && last()!.state !== 'connecting');
  mgr.login('hr', 'me');
  await until(() => last()?.state === 'connected' && !last()?.loggingIn);
}

const cfg = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: '假伺服器',
  model: 'fake-model',
  url: llm.url,
  apiKey: KEY,
  vision: false,
  reasoning: false,
});

function setup() {
  const svc = new MastraService({ dataDir: path.join(root, 'data') });
  svc.mcp = mgr;
  const events: ChatEvent[] = [];
  const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const args = (over: Partial<AgentChatSendArgs> = {}): AgentChatSendArgs => ({
    text: '',
    resourceId: 'me',
    llm: cfg(),
    maxSteps: 6,
    nickname: '',
    assistantName: '',
    folders: [],
    appDataDir: path.join(root, 'app'),
    mcpServers: ['hr'],
    ...over,
  });
  const of = (runId: string) => events.filter((e) => e.runId === runId);
  const asks = (runId: string) =>
    of(runId).filter((e): e is Extract<ChatEvent, { type: 'approvalRequired' }> => e.type === 'approvalRequired');
  return { svc, q, args, of, asks };
}
const CALL = `TOOLCALLS ${JSON.stringify([{ name: 'hr_whoami', args: {} }])}`;

describe('需要驗證身分：真的 Mastra 暫停兩次、接回', { timeout: 90_000 }, () => {
  /** 送出、允許確認卡、等到驗證身分的卡 */
  async function toLoginCard(s: ReturnType<typeof setup>) {
    await loginNow();
    await sleep(LIFE + 300);
    const r = s.q.send(s.args({ text: CALL }));
    expect(await until(() => s.asks(r.runId).length === 1)).toBe(true);
    expect(s.asks(r.runId)[0]?.login).toBeUndefined();
    expect(s.q.respond(r.runId, { decision: 'allow' }, s.args({ threadId: r.threadId }))).toBe(true);
    expect(await until(() => s.asks(r.runId).length === 2)).toBe(true);
    return r;
  }

  it('允許確認 → 過期 → 驗證身分的卡（帶伺服器）；暫停清單也有；登入後接回 → 執行成功', async () => {
    const s = setup();
    const r = await toLoginCard(s);
    const card = s.asks(r.runId)[1]!;
    expect(card).toMatchObject({
      toolName: 'hr_whoami',
      reason: 'HR 需要重新驗證身分',
      login: { serverId: 'hr', profileId: 'me', server: 'HR' },
    });
    expect(last()?.state).toBe('needsLogin');
    await sleep(300);
    expect(await s.svc.suspendedRuns()).toEqual([
      expect.objectContaining({ runId: r.runId, login: { serverId: 'hr', profileId: 'me', server: 'HR' } }),
    ]);
    await loginNow();
    expect(s.q.respond(r.runId, { decision: 'allow' }, s.args({ threadId: r.threadId }))).toBe(true);
    expect(await until(() => s.of(r.runId).some((e) => e.type === 'finish'))).toBe(true);
    const res = s.of(r.runId).find((e) => e.type === 'toolResult');
    expect(JSON.stringify(res)).toMatch(/@example\.com/);
    expect(s.of(r.runId).at(-1)).toMatchObject({ type: 'finish', reason: 'complete' });
  });

  it('驗證身分按取消：回「沒有驗證身分」（不是「拒絕了這個操作」）', async () => {
    const s = setup();
    const r = await toLoginCard(s);
    expect(s.q.respond(r.runId, { decision: 'deny' }, s.args({ threadId: r.threadId }))).toBe(true);
    expect(await until(() => s.of(r.runId).some((e) => e.type === 'finish'))).toBe(true);
    const res = s.of(r.runId).find((e) => e.type === 'toolResult');
    expect(JSON.stringify(res)).toContain('使用者沒有驗證身分');
    expect(s.asks(r.runId)).toHaveLength(2);
  });
});
