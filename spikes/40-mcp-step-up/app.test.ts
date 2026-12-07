// 技術驗證 40 第 2 部分：App 現在的 MCP 管理（McpManager，不改）遇到「機密伺服器的登入過期」時怎麼反應
// 不連外、不呼叫 LLM（工具直接執行，跟 Agent 呼叫的是同一個 execute）
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/40-mcp-step-up/vitest.config.ts app
import fs from 'node:fs';
import { afterAll, beforeAll, describe, it } from 'vitest';
import type { McpServerConfig, McpStatus } from '../../packages/shared/src/index.js';
import { McpManager, type McpToolEnv } from '../../packages/core/src/mcp.js';
import { startFakeStepUp, type FakeStepUp } from './fake-step-up.js';

const OUT = 'spikes/40-mcp-step-up/out-app.json';
const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync(OUT, JSON.stringify(out, null, 2)));

let fake: FakeStepUp;
beforeAll(async () => {
  fake = await startFakeStepUp({ secretLifeMs: 3_000 });
});
afterAll(async () => {
  await fake?.close();
});

const env: McpToolEnv = {
  signal: new AbortController().signal,
  confirm: async () => ({ decision: 'allow' }),
  track: (_id, p) => p,
};
type Exec = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
const statuses: McpStatus[] = [];
const opened: string[] = [];
const mgr = new McpManager((s) => statuses.push(s), {
  save: async () => {},
  open: async (url) => {
    opened.push(new URL(url).searchParams.get('scope') ?? '');
    await fake.browse(url);
  },
});
const last = () => statuses.filter((s) => s.profileId === 'work').at(-1);
const until = async (f: () => boolean, ms = 10_000) => {
  for (let t = 0; t < ms && !f(); t += 50) await new Promise((r) => setTimeout(r, 50));
};
const server = (): McpServerConfig => ({
  id: 'hr',
  name: 'HR',
  type: 'url',
  url: fake.secretUrl,
  permissions: { '*': 'allow' },
  oauth: { clientId: fake.clientId, profiles: { work: {} } },
});
async function callSalary() {
  const tools = mgr.toolsFor(['hr'], env, 'work') as Record<string, Exec>;
  const t = tools.hr_salary;
  if (!t) return { 沒有工具: Object.keys(tools) };
  return { result: await t.execute({}, { agent: { toolCallId: 'c1' } }) };
}
const snap = (label: string, extra: Record<string, unknown> = {}) => {
  const s = last();
  out[label] = { ...extra, state: s?.state, loggingIn: s?.loggingIn, error: s?.error, opened: [...opened], authorize: [...fake.seen.authorize] };
  console.log(label, JSON.stringify(out[label]));
};

describe('技術驗證 40 第 2 部分：App 的 McpManager', { timeout: 60_000 }, () => {
  it('A 設定好：需要登入；登入（第二步驗證）後查薪資', async () => {
    mgr.configure([server()]);
    await until(() => last()?.state === 'needsLogin');
    snap('A 設定後');
    mgr.login('hr', 'work');
    await until(() => last()?.state === 'connected');
    snap('A2 登入後');
    snap('A3 查薪資', await callSalary());
  });

  it('B 過期後（3 秒）查薪資：工具回什麼、狀態變不變', async () => {
    await new Promise((r) => setTimeout(r, 3_500));
    snap('B 過期後查薪資', await callSalary());
    await new Promise((r) => setTimeout(r, 1_000));
    snap('B2 一秒後的狀態');
  });

  it('C 按「在瀏覽器登入」（McpManager.login）：能不能再登入', async () => {
    const before = fake.seen.authorize.length;
    mgr.login('hr', 'work');
    await until(() => fake.seen.authorize.length > before || last()?.state === 'error', 6_000);
    await new Promise((r) => setTimeout(r, 500));
    snap('C 再登入', { 有沒有再登入: fake.seen.authorize.length > before });
    snap('C2 查薪資', await callSalary());
  });

  it('D App 現有的「登出 → 登入」：能不能恢復', async () => {
    await mgr.logout('hr', 'work');
    await until(() => last()?.state === 'needsLogin');
    snap('D 登出後');
    const before = fake.seen.authorize.length;
    mgr.login('hr', 'work');
    await until(() => last()?.state === 'connected' && !last()?.loggingIn);
    snap('D2 再登入', { 有沒有再登入: fake.seen.authorize.length > before });
    snap('D3 查薪資', await callSalary());
  });
});

afterAll(async () => {
  await mgr.closeAll();
});
