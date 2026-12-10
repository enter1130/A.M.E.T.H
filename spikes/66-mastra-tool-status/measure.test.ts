// 技術驗證 66：工具的各種狀態（失敗、拒絕、停止、暫停）改成 Mastra 標準的做法，模型、串流、存下來的各是什麼
// App 現在自己定的：失敗 { error }、拒絕 { error: '使用者拒絕…' }、停止 { error: '使用者已停止' }、暫停後回 { paused: true }
// Mastra 原生的（node_modules/@mastra/core/dist/docs/references/docs-agents-human-in-the-loop.md）：
//   執行前確認 requireToolApproval（函式，每次呼叫決定要不要問）＋ approveToolCall / declineToolCall（reason 交給模型）；
//   執行中暫停 return await suspend(...)；重開後 listSuspendedRuns 找回來；失敗是丟錯
// 這裡測的是 Mastra 的機制（不是模型的行為）：真的 Mastra＋LibSQL＋Memory，模型是本機的假伺服器（TOOLCALLS 照順序呼叫工具）
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/66-mastra-tool-status/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import { Agent } from '@mastra/core/agent';
import { Mastra } from '@mastra/core/mastra';
import { createTool } from '@mastra/core/tools';
import { LocalFilesystem, Workspace } from '@mastra/core/workspace';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { z } from 'zod';
import { startFakeLlm, type FakeLlm } from '../../packages/shared/src/node/index.js';
import { createModel } from '../../packages/core/src/mastra-service.js';
import { toolGuard } from '../../packages/core/src/approval.js';

const DIR = 'spikes/66-mastra-tool-status';
const KEY = 'k';
let llm: FakeLlm;
let dbDir: string;
const out: Record<string, unknown> = {};

beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY, models: ['fake-model'], contextLen: { 'fake-model': 131072 } });
  dbDir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'spike66-')));
});
afterAll(async () => {
  await llm.close();
  // 暫存資料夾的路徑有使用者名稱：換掉（repo 公開）
  const tmp = JSON.stringify(dbDir).slice(1, -1);
  fs.writeFileSync(path.join(DIR, 'out.json'), JSON.stringify(out, null, 2).split(tmp).join('<暫存資料夾>'));
});

/** 工具：失敗時丟錯、按停止時丟錯（看 abortSignal）、慢的（給停止用）、執行中要問的（suspend） */
let slowStarted = () => {};
/** 第四輪用：move 有沒有真的執行、要不要在執行時按停止 */
const ran: string[] = [];
let abortOnStopper: AbortController | undefined;
/** 第 15 項：false＝舊版（執行中 suspend 問確認），true＝新版（不問、不看回覆） */
let legacyIsNew = false;
const tools = {
  move: createTool({
    id: 'move',
    description: '搬移',
    inputSchema: z.object({ to: z.string() }),
    execute: async ({ to }, ctx) => {
      ran.push(`${to}（開始執行時已停止：${String((ctx as { abortSignal?: AbortSignal }).abortSignal?.aborted)}）`);
      return { moved: to };
    },
  }),
  // 執行時按停止（模擬使用者在這一步按停止），自己照常做完
  stopper: createTool({
    id: 'stopper',
    description: '按停止',
    inputSchema: z.object({}),
    execute: async () => {
      abortOnStopper?.abort();
      await new Promise((r) => setTimeout(r, 50));
      return { ok: true };
    },
  }),
  // 先要確認（執行前），執行時又要問（登入過期、填資料）
  gated: createTool({
    id: 'gated',
    description: '先確認、執行中又要問',
    inputSchema: z.object({}),
    suspendSchema: z.object({ card: z.string() }),
    resumeSchema: z.object({ answer: z.string() }),
    execute: async (_i, ctx) => {
      const a = (ctx as { agent?: { resumeData?: { answer?: string }; suspend?: (p: unknown) => Promise<unknown> } })
        .agent;
      ran.push(`gated（resumeData：${JSON.stringify(a?.resumeData ?? null)}）`);
      if (!a?.resumeData?.answer) return await a?.suspend?.({ card: 'login' });
      return { answer: a.resumeData.answer };
    },
  }),
  // 第 15 項：舊版的工具在執行中用 suspend 問確認；新版的同一個工具不問、也不看回覆，直接做
  legacy: createTool({
    id: 'legacy',
    description: '舊版用 suspend 問確認的工具',
    inputSchema: z.object({ to: z.string() }),
    execute: async ({ to }, ctx) => {
      const a = (ctx as { agent?: { resumeData?: unknown; suspend?: (p: unknown) => Promise<unknown> } }).agent;
      if (!legacyIsNew) return await a?.suspend?.({ toolName: 'legacy', level: 'confirm', reason: '搬移' });
      ran.push(`legacy 執行了 ${to}（resumeData：${JSON.stringify(a?.resumeData ?? null)}）`);
      return { moved: to };
    },
  }),
  read: createTool({
    id: 'read',
    description: '讀',
    inputSchema: z.object({ path: z.string() }),
    execute: async ({ path: p }) => {
      if (p.includes('沒有')) throw new Error(`找不到：${p}`);
      return { content: 'ok' };
    },
  }),
  slow: createTool({
    id: 'slow',
    description: '慢',
    inputSchema: z.object({}),
    execute: async (_i, ctx) => {
      slowStarted();
      const signal = (ctx as { abortSignal?: AbortSignal }).abortSignal;
      await new Promise((res, rej) => {
        const t = setTimeout(res, 3000);
        signal?.addEventListener('abort', () => {
          clearTimeout(t);
          rej(new Error('使用者已停止'));
        });
      });
      return { done: true };
    },
  }),
  // 不理會停止、做完手上這個才回（App 的搬移、刪除：每做完一個才檢查停止，回做到哪裡）
  partial: createTool({
    id: 'partial',
    description: '做到一半',
    inputSchema: z.object({}),
    execute: async () => {
      slowStarted();
      await new Promise((r) => setTimeout(r, 400));
      return { done: ['/a', '/b'], stopped: true, note: '使用者停止：已搬 2 個，剩 3 個沒搬' };
    },
  }),
  ask: createTool({
    id: 'ask',
    description: '執行中要問的',
    inputSchema: z.object({ q: z.string() }),
    suspendSchema: z.object({ question: z.string() }),
    resumeSchema: z.object({ answer: z.string() }),
    execute: async ({ q }, ctx) => {
      const a = (ctx as { agent?: { resumeData?: { answer?: string }; suspend?: (p: unknown) => Promise<unknown> } })
        .agent;
      if (!a?.resumeData?.answer) return await a?.suspend?.({ question: q });
      return { answer: a.resumeData.answer };
    },
  }),
};

function makeAgent(workspace?: Workspace) {
  const storage = new LibSQLStore({ id: 's66', url: `file:${path.join(dbDir, 'db.sqlite')}` });
  const memory = new Memory({ storage, options: { lastMessages: 40 } });
  const agent = new Agent({
    ...(workspace ? { workspace } : {}),
    id: 'a',
    name: 'a',
    instructions: 'x',
    model: createModel({
      kind: 'openai-compatible',
      providerName: 'x',
      model: 'fake-model',
      url: llm.url,
      apiKey: KEY,
      vision: false,
      reasoning: false,
    }),
    tools,
    memory,
  });
  new Mastra({ agents: { a: agent }, storage });
  return { agent, memory };
}

/** 只留看得懂的：chunk 的種類和 payload 裡跟工具有關的 */
const brief = (c: { type: string; payload?: Record<string, unknown> }) => {
  const p = c.payload ?? {};
  const keep: Record<string, unknown> = { type: c.type };
  for (const k of ['toolName', 'result', 'error', 'args', 'suspendPayload', 'resumeSchema', 'kind', 'isError'])
    if (k in p) keep[k] = k === 'error' ? String((p.error as Error)?.message ?? p.error) : p[k];
  return keep;
};
const TOOLISH = /tool|finish|error|suspend|approval/;
async function drain(stream: { fullStream: AsyncIterable<unknown> }) {
  const chunks: unknown[] = [];
  for await (const c of stream.fullStream) {
    const x = c as { type: string; payload?: Record<string, unknown> };
    if (TOOLISH.test(x.type) && !/delta|start$/.test(x.type)) chunks.push(brief(x));
  }
  return chunks;
}
/** 存下來的工具呼叫（開啟舊對話時讀的） */
async function stored(memory: Memory, threadId: string) {
  const { messages } = await memory.recall({ threadId, resourceId: 'me' });
  return messages.flatMap((m) =>
    ((m.content as { parts?: { type: string; toolInvocation?: unknown }[] }).parts ?? [])
      .filter((p) => p.type === 'tool-invocation')
      .map((p) => p.toolInvocation),
  );
}
/** 最後一次送給模型的工具結果 */
const toModel = () =>
  (llm.requests.filter((x) => x.body.stream).at(-1)!.body.messages as { role: string; content: unknown }[]).filter(
    (m) => m.role === 'tool',
  );
const say = (calls: unknown[]) => `TOOLCALLS ${JSON.stringify(calls)}`;
const mem = (thread: string) => ({ memory: { thread, resource: 'me' }, maxSteps: 10 });

it('1 失敗：丟錯', async () => {
  const { agent, memory } = makeAgent();
  const s = await agent.stream(say([{ name: 'read', args: { path: '/沒有.pdf' } }]), mem('t1'));
  out['1 失敗（丟錯）'] = { 串流: await drain(s), 給模型: toModel(), 存下來: await stored(memory, 't1') };
});

it('2 執行前確認：requireToolApproval 函式（只問 move），拒絕給原因、允許', async () => {
  const { agent, memory } = makeAgent();
  const asked: string[] = [];
  const gate = ({ toolName }: { toolName: string }) => {
    asked.push(toolName);
    return toolName === 'move';
  };
  const calls = [
    { name: 'read', args: { path: '/a.txt' } },
    { name: 'move', args: { to: '/b' } },
  ];
  const s = await agent.stream(say(calls), { ...mem('t2'), requireToolApproval: gate });
  const first = await drain(s);
  const d = await agent.declineToolCall({ runId: s.runId, reason: '使用者拒絕了這個操作，沒有執行', ...mem('t2') });
  const afterDecline = await drain(d);
  const declined = { 問了哪些: [...asked], 第一段: first, 拒絕後: afterDecline, 給模型: toModel(), 存下來: await stored(memory, 't2') };

  const s2 = await agent.stream(say([{ name: 'move', args: { to: '/c' } }]), { ...mem('t2b'), requireToolApproval: gate });
  const first2 = await drain(s2);
  const ok = await agent.approveToolCall({ runId: s2.runId, ...mem('t2b') });
  out['2 執行前確認'] = {
    拒絕: declined,
    允許: { 第一段: first2, 允許後: await drain(ok), 存下來: await stored(memory, 't2b') },
  };
});

it('3 執行前確認：App 重開後（新的 Mastra，同一個資料庫）找回來再允許', async () => {
  const a1 = makeAgent();
  const s = await a1.agent.stream(say([{ name: 'move', args: { to: '/d' } }]), { ...mem('t3'), requireToolApproval: true });
  const first = await drain(s);
  const a2 = makeAgent();
  const { runs } = await a2.agent.listSuspendedRuns({ threadId: 't3', resourceId: 'me' });
  const run = runs[0];
  const ok = run ? await a2.agent.approveToolCall({ runId: run.runId, toolCallId: run.toolCalls[0]!.toolCallId, ...mem('t3') }) : null;
  out['3 重開後找回來'] = {
    第一段: first,
    找到的: runs.map((r) => ({ toolCalls: r.toolCalls })),
    允許後: ok ? await drain(ok) : '找不到',
    存下來: await a2.memory ? await stored(a2.memory, 't3') : null,
  };
});

it('4 執行中暫停：return await suspend(...)（不回 { paused: true }），接回', async () => {
  const { agent, memory } = makeAgent();
  const s = await agent.stream(say([{ name: 'ask', args: { q: '要寄給誰？' } }]), mem('t4'));
  const first = await drain(s);
  const r = await agent.resumeStream({ answer: '小明' }, { runId: s.runId, ...mem('t4') });
  out['4 執行中暫停'] = { 第一段: first, 接回後: await drain(r), 給模型: toModel(), 存下來: await stored(memory, 't4') };
});

it('5 停止：工具看 abortSignal 丟錯；之後同一個對話再問一句，送給模型的紀錄', async () => {
  const { agent, memory } = makeAgent();
  const ac = new AbortController();
  const started = new Promise<void>((r) => (slowStarted = r));
  const s = await agent.stream(say([{ name: 'slow', args: {} }]), { ...mem('t5'), abortSignal: ac.signal });
  void started.then(() => setTimeout(() => ac.abort(), 100));
  const chunks = await drain(s).catch((e: unknown) => [`丟錯：${String(e)}`]);
  await new Promise((r) => setTimeout(r, 300));
  const st = await stored(memory, 't5');
  const s2 = await agent.stream('下一句', mem('t5'));
  await drain(s2);
  out['5 停止'] = { 串流: chunks, 存下來: st, 下一句送給模型的: llm.requests.filter((x) => x.body.stream).at(-1)!.body.messages };
});

const modelCalls = () => llm.requests.filter((x) => x.body.stream).length;

it('10 suspend 的卡：等的時候按停止（接回時帶已經停止的 abortSignal）；按取消（回一般的結果）', async () => {
  const { agent, memory } = makeAgent();
  const s = await agent.stream(say([{ name: 'ask', args: { q: '要寄給誰？' } }]), mem('t10a'));
  await drain(s);
  const before = modelCalls();
  const ac = new AbortController();
  ac.abort();
  let a: unknown;
  try {
    const r = await agent.resumeStream({ answer: '（已停止）' }, { runId: s.runId, ...mem('t10a'), abortSignal: ac.signal });
    a = await drain(r);
  } catch (e) {
    a = `丟錯：${String(e)}`;
  }
  await new Promise((r) => setTimeout(r, 200));
  const stop = { 接回後: a, 又呼叫模型幾次: modelCalls() - before, 存下來: await stored(memory, 't10a') };
  const { runs } = await agent.listSuspendedRuns({ threadId: 't10a', resourceId: 'me' });

  const s2 = await agent.stream(say([{ name: 'ask', args: { q: '存成 Skill？' } }]), mem('t10b'));
  await drain(s2);
  const r2 = await agent.resumeStream({ answer: '使用者取消了，沒有存成 Skill' }, { runId: s2.runId, ...mem('t10b') });
  out['10 suspend 的卡'] = {
    停止: { ...stop, 之後還在等的: runs.map((r) => r.toolCalls) },
    取消: { 接回後: await drain(r2), 給模型: toModel(), 存下來: await stored(memory, 't10b') },
  };
});

it('6 Workspace 的寫入、建資料夾走 requireToolApproval 的函式：拿到的工具名稱、參數；允許後真的寫了', async () => {
  const docs = path.join(dbDir, 'Docs');
  fs.mkdirSync(docs);
  const ws = new Workspace({ id: 'w', mounts: { '/Docs': new LocalFilesystem({ basePath: docs, instructions: '' }) } });
  const { agent, memory } = makeAgent(ws);
  const seen: unknown[] = [];
  const gate = ({ toolName, args }: { toolName: string; args: unknown }) => {
    seen.push({ toolName, args });
    return /write_file|mkdir/.test(toolName);
  };
  const calls = [
    { name: 'mastra_workspace_list_files', args: { path: '/Docs' } },
    { name: 'mastra_workspace_write_file', args: { path: '/Docs/a.txt', content: 'hi' } },
  ];
  const s = await agent.stream(say(calls), { ...mem('t6'), requireToolApproval: gate });
  const first = await drain(s);
  const ok = await agent.approveToolCall({ runId: s.runId, ...mem('t6') });
  const after = await drain(ok);
  out['6 Workspace 工具'] = {
    函式拿到的: seen,
    第一段: first,
    允許後: after,
    真的寫了: fs.existsSync(path.join(docs, 'a.txt')),
    存下來: await stored(memory, 't6'),
  };
});

it('7 等確認時按停止：a 拒絕時帶已經停止的 abortSignal；b 放著不回，同一個對話再問一句', async () => {
  const { agent, memory } = makeAgent();
  const s = await agent.stream(say([{ name: 'move', args: { to: '/e' } }]), { ...mem('t7a'), requireToolApproval: true });
  const first = await drain(s);
  const before = modelCalls();
  const ac = new AbortController();
  ac.abort();
  let a: unknown;
  try {
    const d = await agent.declineToolCall({ runId: s.runId, reason: '使用者已停止', ...mem('t7a'), abortSignal: ac.signal });
    a = await drain(d);
  } catch (e) {
    a = `丟錯：${String(e)}`;
  }
  const r7a = { 第一段: first, 拒絕後: a, 又呼叫模型幾次: modelCalls() - before, 存下來: await stored(memory, 't7a') };

  const s2 = await agent.stream(say([{ name: 'move', args: { to: '/f' } }]), { ...mem('t7b'), requireToolApproval: true });
  await drain(s2);
  let b: unknown;
  try {
    const n = await agent.stream('不用了，換個話題', { ...mem('t7b'), requireToolApproval: true });
    b = await drain(n);
  } catch (e) {
    b = `丟錯：${String(e)}`;
  }
  const { runs } = await agent.listSuspendedRuns({ threadId: 't7b', resourceId: 'me' });
  out['7 等確認時按停止'] = {
    a拒絕帶停止: r7a,
    b放著不回: {
      再問一句: b,
      送給模型的: llm.requests.filter((x) => x.body.stream).at(-1)!.body.messages,
      之後還在等的: runs.map((r) => r.toolCalls),
      存下來: await stored(memory, 't7b'),
    },
  };
});

it('8 同一步兩個都要問：一個允許、一個拒絕', async () => {
  const { agent, memory } = makeAgent();
  const calls = [{ parallel: [{ name: 'move', args: { to: '/g' } }, { name: 'move', args: { to: '/h' } }] }];
  const s = await agent.stream(say(calls), { ...mem('t8'), requireToolApproval: true });
  const first = (await drain(s)) as { type: string }[];
  const { runs } = await agent.listSuspendedRuns({ threadId: 't8', resourceId: 'me' });
  const ids = runs.flatMap((r) => r.toolCalls.map((c) => c.toolCallId));
  let second: unknown;
  let third: unknown;
  try {
    const ok = await agent.approveToolCall({ runId: s.runId, toolCallId: ids[0]!, ...mem('t8') });
    second = await drain(ok);
    const no = await agent.declineToolCall({ runId: s.runId, toolCallId: ids[1]!, reason: '不要', ...mem('t8') });
    third = await drain(no);
  } catch (e) {
    third = `丟錯：${String(e)}`;
  }
  out['8 同一步兩個'] = {
    第一段: first,
    等著的: runs.map((r) => r.toolCalls),
    允許第一個後: second,
    拒絕第二個後: third,
    存下來: await stored(memory, 't8'),
  };
});

it('9 停止：工具不理會停止、做完手上的才回（做到一半的結果）', async () => {
  const { agent, memory } = makeAgent();
  const ac = new AbortController();
  const started = new Promise<void>((r) => (slowStarted = r));
  const s = await agent.stream(say([{ name: 'partial', args: {} }]), { ...mem('t9'), abortSignal: ac.signal });
  void started.then(() => setTimeout(() => ac.abort(), 100));
  const chunks = await drain(s).catch((e: unknown) => [`丟錯：${String(e)}`]);
  const right = await stored(memory, 't9');
  await new Promise((r) => setTimeout(r, 800));
  out['9 停止後做到一半的結果'] = { 串流: chunks, 剛結束時存下來: right, 等工具做完後存下來: await stored(memory, 't9') };
});

it('11 還沒執行就按停止：同一步兩個工具，第一個執行時按停止，第二個（搬移）還會不會執行；Workspace 的寫入也一樣', async () => {
  const docs = path.join(dbDir, 'Docs11');
  fs.mkdirSync(docs);
  const ws = new Workspace({ id: 'w11', mounts: { '/Docs': new LocalFilesystem({ basePath: docs, instructions: '' }) } });
  const { agent, memory } = makeAgent(ws);
  const once = async (thread: string, second: unknown, parallel: boolean) => {
    ran.length = 0;
    abortOnStopper = new AbortController();
    const calls = parallel ? [{ parallel: [{ name: 'stopper', args: {} }, second] }] : [{ name: 'stopper', args: {} }, second];
    const s = await agent.stream(say(calls), { ...mem(thread), abortSignal: abortOnStopper.signal });
    const chunks = await drain(s).catch((e: unknown) => [`丟錯：${String(e)}`]);
    await new Promise((r) => setTimeout(r, 300));
    return { 串流: chunks, 搬移有沒有執行: [...ran], 存下來: await stored(memory, thread) };
  };
  const write = { name: 'mastra_workspace_write_file', args: { path: '/Docs/a.txt', content: 'hi' } };
  out['11 還沒執行就按停止'] = {
    同一步_搬移: await once('t11a', { name: 'move', args: { to: '/x' } }, true),
    下一步_搬移: await once('t11b', { name: 'move', args: { to: '/y' } }, false),
    同一步_寫入: { ...(await once('t11c', write, true)), 檔案寫了沒: fs.existsSync(path.join(docs, 'a.txt')) },
  };
});

it('12 先確認、執行中又要問（MCP 設成要確認的工具，執行時登入過期）：會不會問兩次確認；每個階段重開後找到的是哪一種', async () => {
  const { agent, memory } = makeAgent();
  ran.length = 0;
  const asked: string[] = [];
  const gate = ({ toolName }: { toolName: string }) => {
    asked.push(toolName);
    return toolName === 'gated';
  };
  const opt = { ...mem('t12'), requireToolApproval: gate };
  const s = await agent.stream(say([{ name: 'gated', args: {} }]), opt);
  const first = await drain(s);
  const stage1 = (await agent.listSuspendedRuns({ threadId: 't12', resourceId: 'me' })).runs.map((r) => r.toolCalls);
  const ok = await agent.approveToolCall({ runId: s.runId, ...opt });
  const second = await drain(ok);
  const stage2 = (await agent.listSuspendedRuns({ threadId: 't12', resourceId: 'me' })).runs.map((r) => r.toolCalls);
  let third: unknown;
  try {
    const r = await agent.resumeStream({ answer: '登入好了' }, { runId: s.runId, ...opt });
    third = await drain(r);
  } catch (e) {
    third = `丟錯：${String(e)}`;
  }
  const stage3 = (await agent.listSuspendedRuns({ threadId: 't12', resourceId: 'me' })).runs.map((r) => r.toolCalls);
  out['12 先確認、執行中又要問'] = {
    確認函式被問了幾次: asked,
    工具執行了幾次: [...ran],
    第一段: first,
    等確認時找到的: stage1,
    允許後: second,
    等登入時找到的: stage2,
    接回後: third,
    最後還在等的: stage3,
    存下來: await stored(memory, 't12'),
  };
});

it('13 判斷函式＋App 重開（新的 Mastra、新的函式）找回來再允許', async () => {
  const a1 = makeAgent();
  const gate = ({ toolName }: { toolName: string }) => toolName === 'move';
  const s = await a1.agent.stream(say([{ name: 'move', args: { to: '/r' } }]), { ...mem('t13'), requireToolApproval: gate });
  await drain(s);
  const a2 = makeAgent();
  const asked: string[] = [];
  const gate2 = ({ toolName }: { toolName: string }) => {
    asked.push(toolName);
    return toolName === 'move';
  };
  const { runs } = await a2.agent.listSuspendedRuns({ threadId: 't13', resourceId: 'me' });
  ran.length = 0;
  const ok = await a2.agent.approveToolCall({
    runId: runs[0]!.runId,
    toolCallId: runs[0]!.toolCalls[0]!.toolCallId,
    ...mem('t13'),
    requireToolApproval: gate2,
  });
  out['13 判斷函式＋重開'] = {
    找到的: runs.map((r) => r.toolCalls),
    允許後: await drain(ok),
    允許後函式又被問: asked,
    執行了: [...ran],
    存下來: await stored(a2.memory, 't13'),
  };
});

it('14 同一步兩個都要問，第一個按「一律允許」（函式之後看到名單就不問）：第二個還會不會問', async () => {
  const { agent, memory } = makeAgent();
  const always = new Set<string>();
  const asked: string[] = [];
  const gate = ({ toolName }: { toolName: string }) => {
    asked.push(`${toolName}（名單裡有：${always.has(toolName)}）`);
    return toolName === 'move' && !always.has(toolName);
  };
  const opt = { ...mem('t14'), requireToolApproval: gate };
  const calls = [{ parallel: [{ name: 'move', args: { to: '/m1' } }, { name: 'move', args: { to: '/m2' } }] }, { name: 'move', args: { to: '/m3' } }];
  const s = await agent.stream(say(calls), opt);
  const first = await drain(s);
  always.add('move');
  const ok = await agent.approveToolCall({ runId: s.runId, ...opt });
  const second = (await drain(ok)) as { type: string }[];
  let third: unknown = '不用再回覆';
  if (second.some((c) => c.type === 'tool-call-approval')) {
    const ok2 = await agent.approveToolCall({ runId: s.runId, ...opt });
    third = await drain(ok2);
  }
  out['14 同一步的一律允許'] = { 函式被問: asked, 第一段: first, 允許第一個後: second, 再允許後: third, 存下來: await stored(memory, 't14') };
});

it('15 舊版留下的暫停（工具裡 suspend 問確認）：升級後工具不看回覆了，按拒絕、按允許各會怎樣', async () => {
  const { agent, memory } = makeAgent();
  const asked: string[] = [];
  const gate = ({ toolName }: { toolName: string }) => {
    asked.push(toolName);
    return toolName === 'legacy';
  };
  const seen: unknown[] = [];
  const guard = () => ({
    hooks: {
      beforeToolCall: toolGuard(new AbortController().signal, (n) =>
        n === 'legacy' ? { level: 'confirm', reason: '搬移' } : undefined,
      ),
    },
  });
  const run = async (thread: string, reply: unknown, useDecline: boolean, extra: Record<string, unknown> = {}) => {
    legacyIsNew = false;
    const s = await agent.stream(say([{ name: 'legacy', args: { to: `/${thread}` } }]), mem(thread));
    const first = await drain(s);
    legacyIsNew = true;
    const before = ran.length;
    let after: unknown;
    try {
      const r = useDecline
        ? await agent.declineToolCall({ runId: s.runId, ...mem(thread), requireToolApproval: gate, reason: '使用者拒絕' } as never)
        : await agent.resumeStream(reply, { runId: s.runId, ...mem(thread), requireToolApproval: gate, ...extra } as never);
      after = await drain(r);
    } catch (e) {
      after = `丟錯：${String((e as Error).message)}`;
    }
    return { 第一段: first, 接回後: after, 工具執行了: ran.slice(before), 給模型: toModel(), 存下來: await stored(memory, thread) };
  };
  out['15 舊版留下的暫停'] = {
    'a 按拒絕（resumeStream）': await run('t15a', { decision: 'deny' }, false),
    'b 按允許（resumeStream）': await run('t15b', { decision: 'allow' }, false),
    'c 按拒絕（declineToolCall）': await run('t15c', null, true),
    // App 的做法：beforeToolCall 擋（packages/core 的 toolGuard）
    'd 按拒絕（resumeStream＋App 的 beforeToolCall）': await run('t15d', { decision: 'deny' }, false, guard()),
    'e 按允許（resumeStream＋App 的 beforeToolCall）': await run('t15e', { decision: 'allow' }, false, guard()),
    'f hook 拿到的': await run('t15f', { decision: 'deny' }, false, {
      hooks: {
        beforeToolCall: (h: Record<string, unknown>) => {
          const c = (h.context ?? {}) as Record<string, unknown>;
          const ag = (c.agent ?? {}) as Record<string, unknown>;
          seen.push({ hook: Object.keys(h), context: Object.keys(c), agent: Object.keys(ag), resumeData: c.resumeData ?? null, agentResumeData: ag.resumeData ?? null, suspendPayload: ag.suspendPayload ?? c.suspendPayload ?? null });
        },
      },
    }),
    hook看到: seen,
    函式被問: asked,
  };
});
