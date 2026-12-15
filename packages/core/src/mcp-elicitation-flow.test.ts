// MCP 伺服器執行工具時要你填資料（elicitation，技術驗證 45）整條走過：真的 Mastra＋LibSQL＋McpManager，本機假的 LLM 和 MCP 伺服器（不連外）
// 新版協定（input_required）、舊版協定（伺服器主動送 elicitation/create）、遠端工作（Tasks）：
// 跳「需要你回答」的卡（Mastra 原生的 suspend）→ 沒回答前不會做 → 回答後接著做、只做一次；拒絕、停止、Agent 重新啟動、兩個對話同時
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { ChatQueue } from './chat-queue.js';
import { MastraService } from './mastra-service.js';
import { McpManager } from './mcp.js';
import { startFakeElicitMcp, type FakeElicitMcp } from './testing/fake-elicit-mcp.js';

const KEY = 'elicit-key-SECRET-7d2a';
let llm: FakeLlm;
let fake: FakeElicitMcp;
let root: string;
let mgr: McpManager;
const managers: McpManager[] = [];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 20_000) => {
  for (let t = 0; t < ms && !ok(); t += 25) await sleep(25);
  return ok();
};

/** 一個 McpManager，連到 servers，等全部連上 */
async function manager(servers: McpServerConfig[]) {
  const up = new Set<string>();
  const m = new McpManager((s) => s.state === 'connected' && up.add(s.serverId));
  managers.push(m);
  m.configure(servers);
  expect(await until(() => servers.every((s) => up.has(s.id)))).toBe(true);
  return m;
}
const countFile = () => path.join(root, `tasks-${Math.random().toString(36).slice(2)}.txt`);
const tasksServer = (
  file: string,
  permissions: McpServerConfig['permissions'] = { '*': 'allow' },
): McpServerConfig => ({
  id: 'jobs',
  name: 'Jobs',
  type: 'local',
  command: process.execPath,
  args: [path.join(import.meta.dirname, 'testing', 'fake-elicit-tasks-mcp.ts')],
  env: { COUNT_FILE: file },
  permissions,
});
const lines = (file: string) =>
  fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : [];

beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY, models: ['fake-model'] });
  fake = await startFakeElicitMcp();
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'elicit-'));
  mgr = await manager([
    { id: 'mail', name: 'Mail', type: 'url', url: fake.url, permissions: { '*': 'allow' } },
    { id: 'old', name: 'Old', type: 'url', url: fake.legacyUrl, permissions: { '*': 'allow' } },
    { id: 'ask', name: 'Ask', type: 'url', url: fake.url, permissions: { '*': 'ask' } },
  ]);
});
afterAll(async () => {
  await Promise.all(managers.map((m) => m.closeAll()));
  await fake.close();
  await llm.close();
});

const cfg = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: '假伺服器',
  model: 'fake-model',
  url: llm.url,
  apiKey: KEY,
  vision: false,
  reasoning: false,
});

function setup(m = mgr, data = path.join(root, 'data')) {
  const svc = new MastraService({ dataDir: data });
  svc.mcp = m;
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
    mcpServers: ['mail', 'old', 'ask', 'jobs'],
    ...over,
  });
  const of = (runId: string) => events.filter((e) => e.runId === runId);
  const asks = (runId: string) =>
    of(runId).filter((e): e is Extract<ChatEvent, { type: 'approvalRequired' }> => e.type === 'approvalRequired');
  const result = (runId: string) => JSON.stringify(of(runId).find((e) => e.type === 'toolResult') ?? null);
  const finished = (runId: string) => until(() => of(runId).some((e) => e.type === 'finish'));
  return { svc, q, args, of, asks, result, finished };
}
const call = (name: string, args: unknown) => `TOOLCALLS ${JSON.stringify([{ name, args }])}`;
const ALLOW = { choice: 'ALLOW_ONCE' };

describe('MCP 伺服器要你填資料：新版協定（input_required）', { timeout: 90_000 }, () => {
  it('跳「需要你回答」的卡（伺服器的說明、表單）；暫停中沒寄出、暫停清單也有；送出後接著做、只寄一次', async () => {
    const s = setup();
    const sent0 = fake.sent.length;
    const r = s.q.send(s.args({ text: call('mail_send_message', { to: 'boss@example.com' }) }));
    expect(await until(() => s.asks(r.runId).length === 1)).toBe(true);
    expect(s.asks(r.runId)[0]).toMatchObject({
      toolName: 'mail_send_message',
      level: 'input',
      reason: 'Mail 需要你回答',
      input: {
        server: 'Mail',
        message: 'Allow the agent to send an email to boss@example.com?',
        fields: [
          {
            key: 'choice',
            type: 'string',
            required: true,
            options: [
              { value: 'ALLOW_ONCE', label: 'Allow once' },
              { value: 'DENY_ONCE', label: "Don't allow" },
            ],
          },
        ],
      },
    });
    await sleep(300);
    expect(fake.sent.length).toBe(sent0);
    expect(await s.svc.suspendedRuns()).toEqual([
      expect.objectContaining({ runId: r.runId, level: 'input', input: expect.objectContaining({ server: 'Mail' }) }),
    ]);
    expect(s.q.respond(r.runId, { decision: 'allow', content: ALLOW }, s.args({ threadId: r.threadId }))).toBe(true);
    expect(await s.finished(r.runId)).toBe(true);
    expect(fake.sent.slice(sent0)).toEqual(['boss@example.com']);
    expect(s.result(r.runId)).toContain('sent to boss@example.com');
    expect(s.of(r.runId)).toContainEqual(expect.objectContaining({ type: 'userResponded', decision: 'allow' }));
    expect(s.asks(r.runId)).toHaveLength(1);
    expect(s.of(r.runId).at(-1)).toMatchObject({ type: 'finish', reason: 'complete' });
  });

  it('拒絕：伺服器收到拒絕、沒寄出', async () => {
    const s = setup();
    const sent0 = fake.sent.length;
    const r = s.q.send(s.args({ text: call('mail_send_message', { to: 'no@example.com' }) }));
    expect(await until(() => s.asks(r.runId).length === 1)).toBe(true);
    expect(s.q.respond(r.runId, { decision: 'deny' }, s.args({ threadId: r.threadId }))).toBe(true);
    expect(await s.finished(r.runId)).toBe(true);
    expect(fake.sent.length).toBe(sent0);
    expect(s.result(r.runId)).toContain('declined');
  });

  it('「詢問」的工具：先跳確認卡、允許後再跳「需要你回答」；回答後寄出一次，工具的圖存進附件資料夾', async () => {
    const s = setup();
    const sent0 = fake.sent.length;
    const r = s.q.send(s.args({ text: call('ask_send_message', { to: 'two@example.com' }) }));
    expect(await until(() => s.asks(r.runId).length === 1)).toBe(true);
    expect(s.asks(r.runId)[0]).toMatchObject({ level: 'confirm' });
    expect(s.q.respond(r.runId, { decision: 'allow' }, s.args({ threadId: r.threadId }))).toBe(true);
    expect(await until(() => s.asks(r.runId).length === 2)).toBe(true);
    expect(s.asks(r.runId)[1]).toMatchObject({ level: 'input' });
    expect(fake.sent.length).toBe(sent0);
    expect(s.q.respond(r.runId, { decision: 'allow', content: ALLOW }, s.args({ threadId: r.threadId }))).toBe(true);
    expect(await s.finished(r.runId)).toBe(true);
    expect(fake.sent.slice(sent0)).toEqual(['two@example.com']);
    // 接回（resumeStream）後做完的工具：afterToolCall 存圖（技術驗證 81）
    const id = (s.of(r.runId).find((e) => e.type === 'toolCall') as { toolCallId: string }).toolCallId;
    const file = path.join(root, 'app', 'attachments', r.threadId, `tool-${id}-1.png`);
    expect(fs.readFileSync(file).subarray(0, 4).toString('hex')).toBe('89504e47');
  });

  it('「詢問」的工具等確認時 Agent 重新啟動：MCP 設定一送來就算得出確認卡（不用等連線）；允許後接著做', async () => {
    const data = path.join(root, 'ask-restart');
    const s1 = setup(mgr, data);
    const sent0 = fake.sent.length;
    const r = s1.q.send(s1.args({ text: call('ask_send_message', { to: 'three@example.com' }) }));
    expect(await until(() => s1.asks(r.runId).length === 1)).toBe(true);
    const card = { toolName: 'ask_send_message', level: 'confirm', reason: 'Ask：send_message' };
    expect(s1.asks(r.runId)[0]).toMatchObject({ ...card, args: { to: 'three@example.com' } });
    await sleep(300);
    const lastSeq = s1.of(r.runId).at(-1)!.seq;
    // 重新啟動：新的 McpManager，設定還沒送來。Agent 啟動時只要知道是哪些回答（放回佇列），不算確認卡
    let up = false;
    const m2 = new McpManager((st) => st.state === 'connected' && (up = true));
    managers.push(m2);
    const s2 = setup(m2, data);
    const parked = await s2.svc.parkedRuns();
    expect(parked).toEqual([
      { runId: r.runId, threadId: r.threadId, resourceId: 'me', toolCallId: expect.any(String) },
    ]);
    // Main 送來設定（連線還在連）：確認卡的等級、標題算得出來
    m2.configure([{ id: 'ask', name: 'Ask', type: 'url', url: fake.url, permissions: { '*': 'ask' } }]);
    expect(await s2.svc.suspendedRuns()).toMatchObject([{ ...parked[0], ...card, args: { to: 'three@example.com' } }]);
    expect(await until(() => up)).toBe(true);
    s2.q.adopt(parked[0]!);
    expect(s2.q.respond(r.runId, { decision: 'allow' }, s2.args({ threadId: r.threadId }), lastSeq)).toBe(true);
    expect(await until(() => s2.asks(r.runId).length === 1)).toBe(true);
    expect(s2.asks(r.runId)[0]).toMatchObject({ level: 'input' });
    expect(fake.sent.length).toBe(sent0);
    expect(s2.q.respond(r.runId, { decision: 'allow', content: ALLOW }, s2.args({ threadId: r.threadId }))).toBe(true);
    expect(await s2.finished(r.runId)).toBe(true);
    expect(fake.sent.slice(sent0)).toEqual(['three@example.com']);
  });

  it('伺服器接著問第二題：不再跳卡（拒絕），只問使用者一次、沒寄出', async () => {
    const s = setup();
    const sent0 = fake.sent.length;
    const r = s.q.send(s.args({ text: call('mail_two_step', {}) }));
    expect(await until(() => s.asks(r.runId).length === 1)).toBe(true);
    expect(s.asks(r.runId)[0]?.input?.message).toBe('Who should receive it?');
    expect(
      s.q.respond(r.runId, { decision: 'allow', content: { to: 'x@example.com' } }, s.args({ threadId: r.threadId })),
    ).toBe(true);
    expect(await s.finished(r.runId)).toBe(true);
    expect(s.asks(r.runId)).toHaveLength(1);
    expect(fake.sent.length).toBe(sent0);
    expect(s.result(r.runId)).toContain('declined');
  });

  it('Agent 重新啟動：找得到暫停中的卡（含表單）；回答後接著做、只寄一次', async () => {
    const data = path.join(root, 'restart');
    const s1 = setup(mgr, data);
    const sent0 = fake.sent.length;
    const r = s1.q.send(s1.args({ text: call('mail_send_message', { to: 'again@example.com' }) }));
    expect(await until(() => s1.asks(r.runId).length === 1)).toBe(true);
    await sleep(300);
    const lastSeq = s1.of(r.runId).at(-1)!.seq;
    const s2 = setup(mgr, data);
    const found = await s2.svc.suspendedRuns();
    expect(found).toEqual([
      expect.objectContaining({ runId: r.runId, level: 'input', input: s1.asks(r.runId)[0]!.input }),
    ]);
    s2.q.adopt({ runId: r.runId, threadId: r.threadId, toolCallId: found[0]!.toolCallId });
    expect(
      s2.q.respond(r.runId, { decision: 'allow', content: ALLOW }, s2.args({ threadId: r.threadId }), lastSeq),
    ).toBe(true);
    expect(await s2.finished(r.runId)).toBe(true);
    expect(fake.sent.slice(sent0)).toEqual(['again@example.com']);
  });

  it('兩個對話同時要回答：各自一張卡、答案不會交錯', async () => {
    const s = setup();
    const sent0 = fake.sent.length;
    const a = s.q.send(s.args({ text: call('mail_send_message', { to: 'a@example.com' }) }));
    const b = s.q.send(s.args({ text: call('mail_send_message', { to: 'b@example.com' }) }));
    expect(await until(() => s.asks(a.runId).length === 1 && s.asks(b.runId).length === 1)).toBe(true);
    expect(s.asks(a.runId)[0]?.input?.message).toContain('a@example.com');
    expect(s.asks(b.runId)[0]?.input?.message).toContain('b@example.com');
    expect(s.q.respond(b.runId, { decision: 'allow', content: ALLOW }, s.args({ threadId: b.threadId }))).toBe(true);
    expect(await s.finished(b.runId)).toBe(true);
    expect(fake.sent.slice(sent0)).toEqual(['b@example.com']);
    expect(s.q.respond(a.runId, { decision: 'deny' }, s.args({ threadId: a.threadId }))).toBe(true);
    expect(await s.finished(a.runId)).toBe(true);
    expect(fake.sent.slice(sent0)).toEqual(['b@example.com']);
  });
});

describe('MCP 伺服器要你填資料：舊版協定（伺服器主動送 elicitation/create）', { timeout: 90_000 }, () => {
  it('跳卡、暫停中沒寄出；送出後接著做、只寄一次', async () => {
    const s = setup();
    const sent0 = fake.sent.length;
    const r = s.q.send(s.args({ text: call('old_send_message', { to: 'legacy@example.com' }) }));
    expect(await until(() => s.asks(r.runId).length === 1)).toBe(true);
    expect(s.asks(r.runId)[0]).toMatchObject({ level: 'input', input: { server: 'Old' } });
    await sleep(300);
    expect(fake.sent.length).toBe(sent0);
    expect(s.q.respond(r.runId, { decision: 'allow', content: ALLOW }, s.args({ threadId: r.threadId }))).toBe(true);
    expect(await s.finished(r.runId)).toBe(true);
    expect(fake.sent.slice(sent0)).toEqual(['legacy@example.com']);
  });
});

describe('MCP 伺服器要你填資料：遠端工作（Tasks）', { timeout: 120_000 }, () => {
  it('跳卡；回答後接回同一個工作（伺服器只開一個工作）', async () => {
    const file = countFile();
    const m = await manager([tasksServer(file)]);
    const s = setup(m);
    const r = s.q.send(s.args({ text: call('jobs_approve_job', { n: 7 }), mcpServers: ['jobs'] }));
    expect(await until(() => s.asks(r.runId).length === 1)).toBe(true);
    expect(s.asks(r.runId)[0]).toMatchObject({
      level: 'input',
      input: {
        server: 'Jobs',
        message: 'Continue job 7?',
        fields: [expect.objectContaining({ key: 'ok', type: 'boolean' })],
      },
    });
    expect(lines(file)).toEqual(['start']);
    expect(s.q.respond(r.runId, { decision: 'allow', content: { ok: true } }, s.args({ threadId: r.threadId }))).toBe(
      true,
    );
    expect(await s.finished(r.runId)).toBe(true);
    expect(s.result(r.runId)).toContain('工作 7 完成');
    expect(lines(file)).toEqual(['start', 'done']);
  });

  it('拒絕：工作沒做完、沒有多開工作', async () => {
    const file = countFile();
    const m = await manager([tasksServer(file)]);
    const s = setup(m);
    const r = s.q.send(s.args({ text: call('jobs_approve_job', { n: 8 }), mcpServers: ['jobs'] }));
    expect(await until(() => s.asks(r.runId).length === 1)).toBe(true);
    expect(s.q.respond(r.runId, { decision: 'deny' }, s.args({ threadId: r.threadId }))).toBe(true);
    expect(await s.finished(r.runId)).toBe(true);
    expect(lines(file)).toEqual(['start']);
    expect(s.result(r.runId)).toContain('declined');
  });

  it('等的時候按停止：回答停止、沒有多開工作', async () => {
    const file = countFile();
    const m = await manager([tasksServer(file)]);
    const s = setup(m);
    // 記下向伺服器取消的遠端工作（Mastra MCPClient 原生的 tasks.cancel）
    type Tasks = { cancel(server: string, taskId: string): Promise<unknown> };
    const conns = (m as unknown as { conns: Map<string, { client?: { tasks: Tasks } }> }).conns;
    const client = [...conns.values()][0]!.client!;
    const tasks = client.tasks;
    const cancelled: string[] = [];
    // tasks 每次讀都是新的物件：換成固定的一個，才記得到
    Object.defineProperty(client, 'tasks', {
      get: () => ({
        cancel: (server: string, taskId: string) => (
          cancelled.push(`${server}:${typeof taskId}`),
          tasks.cancel(server, taskId)
        ),
      }),
    });
    const r = s.q.send(s.args({ text: call('jobs_approve_job', { n: 9 }), mcpServers: ['jobs'] }));
    expect(await until(() => s.asks(r.runId).length === 1)).toBe(true);
    expect(s.q.stop(r.runId, s.args({ threadId: r.threadId }))).toBe(true);
    expect(await s.finished(r.runId)).toBe(true);
    expect(s.of(r.runId).at(-1)).toMatchObject({ type: 'finish', reason: 'stopped' });
    await sleep(300);
    expect(lines(file)).toEqual(['start']);
    // 伺服器上等答案的工作也取消了（不然它一直等）
    expect(cancelled).toEqual(['jobs:string']);
  });

  it('Agent 重新啟動（伺服器程式也重開、工作不在了）：回答後回清楚的錯誤，不會多開一個工作', async () => {
    const file = countFile();
    const data = path.join(root, 'tasks-restart');
    const m1 = await manager([tasksServer(file)]);
    const s1 = setup(m1, data);
    const r = s1.q.send(s1.args({ text: call('jobs_approve_job', { n: 10 }), mcpServers: ['jobs'] }));
    expect(await until(() => s1.asks(r.runId).length === 1)).toBe(true);
    await sleep(300);
    const lastSeq = s1.of(r.runId).at(-1)!.seq;
    await m1.closeAll();
    const m2 = await manager([tasksServer(file)]);
    const s2 = setup(m2, data);
    const found = await s2.svc.suspendedRuns();
    expect(found).toEqual([expect.objectContaining({ runId: r.runId, level: 'input' })]);
    s2.q.adopt({ runId: r.runId, threadId: r.threadId, toolCallId: found[0]!.toolCallId });
    expect(
      s2.q.respond(r.runId, { decision: 'allow', content: { ok: true } }, s2.args({ threadId: r.threadId }), lastSeq),
    ).toBe(true);
    expect(await s2.finished(r.runId)).toBe(true);
    expect(s2.result(r.runId)).toContain('遠端工作沒有做完');
    expect(lines(file)).toEqual(['start']);
  });
});

describe('伺服器的工具清單變了（tools/list_changed）', { timeout: 60_000 }, () => {
  it('重新取得工具：設定頁的清單、這次回答的工具都有新加的', async () => {
    const statuses: { serverId: string; toolCount?: number }[] = [];
    const m = new McpManager((s) => statuses.push(s));
    managers.push(m);
    m.configure([{ id: 'old2', name: 'Old2', type: 'url', url: fake.legacyUrl, permissions: { '*': 'allow' } }]);
    expect(await until(() => statuses.some((s) => s.toolCount !== undefined))).toBe(true);
    expect(m.listTools('old2').map((t) => t.name)).not.toContain('extra');
    const env = {
      signal: new AbortController().signal,
      track: <T>(_: string, p: Promise<T>) => p,
    };
    const tools = (await m.toolsFor(['old2'], env)) as Record<
      string,
      { execute: (i: unknown, c: unknown) => Promise<unknown> }
    >;
    expect(JSON.stringify(await tools.old2_add_tool!.execute({}, {}))).toContain('added');
    expect(await until(() => m.listTools('old2').some((t) => t.name === 'extra'))).toBe(true);
    expect(statuses.at(-1)).toMatchObject({ serverId: 'old2', state: 'connected', toolCount: 3 });
    expect(Object.keys(await m.toolsFor(['old2'], env))).toContain('old2_extra');
  });
});
