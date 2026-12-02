// 技術驗證 21 第 3 段（09 §21，寫核心程式之前，審查者提的）：假 LLM，不連外
//   P1. 暫停時存下來的狀態裡有沒有金鑰（requestContext 帶模型設定）：搜資料庫資料夾裡的每個檔案
//   P2. 工具搜尋（MCP 工具很多時，ToolSearchProcessor）：載入的工具也能暫停、重開後接回
//   P3. 接回時那個工具已經不在了（例如 MCP 伺服器關掉）：會怎樣、暫停的狀態會不會清掉
//   P4. 註冊到 Mastra 之後：主控台有沒有印出對話內容；Skill（依 requestContext 決定）接回後還在
//   P5. 同一步兩個工具、toolCallConcurrency: 1（第 2 段的 C 其實是兩步各一個，重驗）
// 執行：在專案根目錄 npx vitest run --config spikes/21-suspend/vitest.config.ts spikes/21-suspend/part3.test.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { ToolSearchProcessor } from '@mastra/core/processors';
import { RequestContext } from '@mastra/core/request-context';
import { createTool } from '@mastra/core/tools';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { startFakeLlm } from '../../packages/shared/src/node/fake-llm.js';

const KEY = 'sk-spike21-SECRET-7f3a9c01';
const HEADER = 'hdr-spike21-SECRET-b2e4';
let llm: Awaited<ReturnType<typeof startFakeLlm>>;
beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY, models: ['fake-model'] });
});
afterAll(() => llm.close());

function build(dbFile: string) {
  const storage = new LibSQLStore({ id: 'spike21c', url: 'file:' + dbFile.replace(/\\/g, '/') });
  const memory = new Memory({ storage, options: { generateTitle: false } });
  const agent = new Agent({
    id: 'assistant',
    name: 'assistant',
    instructions: '你是助理。',
    model: ({ requestContext }) => requestContext.get('model') as never,
    skills: ({ requestContext }) => (requestContext.get('skills') as string[] | undefined) ?? [],
    memory,
  });
  agent.__setLogger(noopLogger);
  const mastra = new Mastra({ agents: { assistant: agent }, storage, logger: noopLogger });
  return { agent: mastra.getAgent('assistant'), memory };
}

const rc = (skills?: string[]) => {
  const c = new RequestContext();
  c.set('model', { id: 'custom/fake-model', url: llm.url, apiKey: KEY, headers: { 'x-spike': HEADER } });
  if (skills) c.set('skills', skills);
  return c;
};

const mkTool = (id: string, seen: unknown[]) =>
  createTool({
    id,
    description: `${id}：回聲`,
    inputSchema: z.object({ x: z.string() }),
    suspendSchema: z.object({ ask: z.string() }),
    resumeSchema: z.object({ decision: z.enum(['allow', 'deny']) }),
    execute: async (input, ctx) => {
      const a = ctx?.agent;
      if (!a?.resumeData) {
        seen.push({ [id]: '暫停' });
        await a?.suspend({ ask: id });
        return { suspended: true };
      }
      seen.push({ [id]: a.resumeData });
      return { done: input.x };
    },
  });

const drain = async (s: { fullStream: AsyncIterable<{ type: string; payload?: unknown }> }) => {
  const types: string[] = [];
  let suspended: { toolCallId?: string; toolName?: string } | null = null;
  let text = '';
  let err = '';
  for await (const c of s.fullStream) {
    types.push(c.type);
    const p = c.payload as Record<string, unknown> | undefined;
    if (c.type === 'tool-call-suspended') suspended = p as never;
    if (c.type === 'text-delta') text += String(p?.text ?? '');
    if (c.type === 'error') err = JSON.stringify(p).slice(0, 200);
  }
  return { types: [...new Set(types)], suspended, text, err };
};
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'spike21c-'));
const script = (steps: unknown[]) => `TOOLCALLS ${JSON.stringify(steps)}`;

describe('技術驗證 21 第 3 段', () => {
  it('P1：暫停時存下來的狀態裡沒有金鑰', { timeout: 60_000 }, async () => {
    const dir = tmpDir();
    const db = path.join(dir, 'a.db');
    const seen: unknown[] = [];
    const A = build(db);
    const s = await A.agent.stream(script([{ name: 'toolA', args: { x: '1' } }]), {
      runId: 'run-p1',
      memory: { thread: 'th-p1', resource: 'p1' },
      toolsets: { t: { toolA: mkTool('toolA', seen) } },
      requestContext: rc(),
      maxSteps: 4,
    } as never);
    const r = await drain(s as never);
    await new Promise((x) => setTimeout(x, 300));
    const hits: string[] = [];
    for (const f of fs.readdirSync(dir)) {
      const buf = fs.readFileSync(path.join(dir, f));
      for (const secret of [KEY, HEADER])
        if (buf.includes(Buffer.from(secret)) || buf.includes(Buffer.from(secret, 'utf16le'))) hits.push(`${f}:${secret === KEY ? 'KEY' : 'HEADER'}`);
    }
    console.log('P1. 金鑰：', JSON.stringify({ 暫停: !!r.suspended, 檔案: fs.readdirSync(dir), 找到: hits }));
    expect(r.suspended).toBeTruthy();
  });

  it('P1b：requestContext 只放回答 ID，模型設定放在記憶體查：存下來的狀態裡沒有金鑰，重開後接回照樣可以', { timeout: 60_000 }, async () => {
    const dir = tmpDir();
    const db = path.join(dir, 'a.db');
    const models = new Map<string, unknown>();
    const buildB = () => {
      const storage = new LibSQLStore({ id: 'spike21d', url: 'file:' + db.replace(/\\/g, '/') });
      const memory = new Memory({ storage, options: { generateTitle: false } });
      const agent = new Agent({
        id: 'assistant',
        name: 'assistant',
        instructions: '你是助理。',
        model: ({ requestContext }) => models.get(String(requestContext.get('runId'))) as never,
        memory,
      });
      agent.__setLogger(noopLogger);
      return new Mastra({ agents: { assistant: agent }, storage, logger: noopLogger }).getAgent('assistant');
    };
    const ctx = () => {
      const c = new RequestContext();
      c.set('runId', 'run-p1b');
      return c;
    };
    const cfg = { id: 'custom/fake-model', url: llm.url, apiKey: KEY, headers: { 'x-spike': HEADER } };
    const seen: unknown[] = [];
    models.set('run-p1b', cfg);
    const A = buildB();
    const mem = { thread: 'th-p1b', resource: 'p1' };
    const r1 = await drain((await A.stream(script([{ name: 'toolA', args: { x: '1' } }]), { runId: 'run-p1b', memory: mem, toolsets: { t: { toolA: mkTool('toolA', seen) } }, requestContext: ctx(), maxSteps: 4 } as never)) as never);
    await new Promise((x) => setTimeout(x, 300));
    const hits: string[] = [];
    for (const f of fs.readdirSync(dir)) {
      const buf = fs.readFileSync(path.join(dir, f));
      for (const secret of [KEY, HEADER]) if (buf.includes(Buffer.from(secret)) || buf.includes(Buffer.from(secret, 'utf16le'))) hits.push(`${f}:${secret === KEY ? 'KEY' : 'HEADER'}`);
    }
    // 重開：記憶體是空的，Main 重新送設定進來
    models.clear();
    models.set('run-p1b', cfg);
    const B = buildB();
    const r2 = await drain((await B.resumeStream({ decision: 'allow' }, { runId: 'run-p1b', toolCallId: r1.suspended?.toolCallId, memory: mem, toolsets: { t: { toolA: mkTool('toolA', seen) } }, requestContext: ctx(), maxSteps: 4 } as never)) as never);
    const hits2: string[] = [];
    for (const f of fs.readdirSync(dir)) {
      const buf = fs.readFileSync(path.join(dir, f));
      for (const secret of [KEY, HEADER]) if (buf.includes(Buffer.from(secret)) || buf.includes(Buffer.from(secret, 'utf16le'))) hits2.push(`${f}:${secret === KEY ? 'KEY' : 'HEADER'}`);
    }
    console.log('P1b. 只放回答 ID：', JSON.stringify({ 暫停: !!r1.suspended, 暫停後找到: hits, 接回: r2.types.includes('finish'), 回答: r2.text.slice(0, 30), 接回後找到: hits2 }));
    expect(hits).toEqual([]);
    expect(hits2).toEqual([]);
  });

  it('P2：工具搜尋載入的工具也能暫停、重開後接回', { timeout: 60_000 }, async () => {
    const db = path.join(tmpDir(), 'a.db');
    const seen: unknown[] = [];
    const procs = (s: unknown[]) => [
      new ToolSearchProcessor({ tools: { fake_echo: mkTool('fake_echo', s) } as never, search: { topK: 5 }, storage: 'context', injectCatalog: true }),
    ];
    const A = build(db);
    const mem = { thread: 'th-p2', resource: 'p1' };
    const s1 = await A.agent.stream(
      script([
        { name: 'search_tools', args: { query: 'echo 回聲' } },
        { name: 'load_tool', args: { toolName: 'fake_echo' } },
        { name: 'fake_echo', args: { x: '你好' } },
      ]),
      { runId: 'run-p2', memory: mem, inputProcessors: procs(seen), requestContext: rc(), maxSteps: 6 } as never,
    );
    const r1 = await drain(s1 as never);
    const seen2: unknown[] = [];
    const B = build(db);
    const s2 = await B.agent.resumeStream({ decision: 'allow' }, {
      runId: 'run-p2',
      toolCallId: r1.suspended?.toolCallId,
      memory: mem,
      inputProcessors: procs(seen2),
      requestContext: rc(),
      maxSteps: 6,
    } as never);
    const r2 = await drain(s2 as never);
    const left = await B.agent.listSuspendedRuns({ threadId: 'th-p2', resourceId: 'p1' });
    console.log('P2. 工具搜尋：', JSON.stringify({ 暫停的工具: r1.suspended?.toolName, 第一段: seen, 接回: seen2, 事件: r2.types, 錯誤: r2.err, 回答: r2.text.slice(0, 40), 還有暫停的: left.runs.length }));
  });

  it('P3：接回時工具已經不在了', { timeout: 60_000 }, async () => {
    const db = path.join(tmpDir(), 'a.db');
    const seen: unknown[] = [];
    const A = build(db);
    const mem = { thread: 'th-p3', resource: 'p1' };
    const s1 = await A.agent.stream(script([{ name: 'toolA', args: { x: '1' } }]), {
      runId: 'run-p3',
      memory: mem,
      toolsets: { t: { toolA: mkTool('toolA', seen) } },
      requestContext: rc(),
      maxSteps: 4,
    } as never);
    const r1 = await drain(s1 as never);
    const B = build(db);
    let thrown = '';
    let r2: Awaited<ReturnType<typeof drain>> | null = null;
    try {
      const s2 = await B.agent.resumeStream({ decision: 'allow' }, {
        runId: 'run-p3',
        toolCallId: r1.suspended?.toolCallId,
        memory: mem,
        toolsets: { t: {} },
        requestContext: rc(),
        maxSteps: 4,
      } as never);
      r2 = await drain(s2 as never);
    } catch (e) {
      thrown = String((e as Error).message).slice(0, 200);
    }
    const left = await B.agent.listSuspendedRuns({ threadId: 'th-p3', resourceId: 'p1' });
    console.log('P3. 工具不在了：', JSON.stringify({ 丟出: thrown, 事件: r2?.types, 錯誤: r2?.err, 回答: r2?.text.slice(0, 60), 還有暫停的: left.runs.length }));
  });

  it('P4：主控台沒有對話內容；Skill 接回後還在', { timeout: 60_000 }, async () => {
    const db = path.join(tmpDir(), 'a.db');
    const skillRoot = tmpDir();
    const sd = path.join(skillRoot, 'skill-7f3a');
    fs.mkdirSync(sd);
    fs.writeFileSync(path.join(sd, 'SKILL.md'), '---\nname: skill-7f3a\ndescription: "使用者要寫週報時使用"\nmetadata: {"displayName":"整理週報"}\n---\n\n# 整理週報\n照三段整理。\n');
    const logged: string[] = [];
    const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    for (const k of Object.keys(orig) as (keyof typeof orig)[]) console[k] = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
    const seen: unknown[] = [];
    const mem = { thread: 'th-p4', resource: 'p1' };
    try {
      const A = build(db);
      const s1 = await A.agent.stream(script([{ name: 'toolA', args: { x: '機密內容-對話' } }]), {
        runId: 'run-p4',
        memory: mem,
        toolsets: { t: { toolA: mkTool('toolA', seen) } },
        requestContext: rc([sd]),
        maxSteps: 4,
      } as never);
      const r1 = await drain(s1 as never);
      const B = build(db);
      const s2 = await B.agent.resumeStream({ decision: 'allow' }, {
        runId: 'run-p4',
        toolCallId: r1.suspended?.toolCallId,
        memory: mem,
        toolsets: { t: { toolA: mkTool('toolA', seen) } },
        requestContext: rc([sd]),
        maxSteps: 4,
      } as never);
      await drain(s2 as never);
    } finally {
      Object.assign(console, orig);
    }
    const last = llm.requests.filter((x) => x.body.stream).at(-1)!.body;
    const sys = JSON.stringify((last.messages as { role: string }[]).filter((m) => m.role === 'system'));
    const tools = ((last.tools ?? []) as { function: { name: string } }[]).map((t) => t.function.name);
    console.log('P4. 主控台：', JSON.stringify({ 行數: logged.length, 有對話內容: logged.some((l) => l.includes('機密內容')), 前幾行: logged.slice(0, 3).map((l) => l.slice(0, 80)), 接回後Skill在指示: sys.includes('skill-7f3a'), skill工具: tools.filter((n) => n.startsWith('skill')) }));
  });

  it('P5：同一步兩個工具、一次一個', { timeout: 60_000 }, async () => {
    const db = path.join(tmpDir(), 'a.db');
    const seen: unknown[] = [];
    const A = build(db);
    const mem = { thread: 'th-p5', resource: 'p1' };
    const base = { memory: mem, toolsets: { t: { toolA: mkTool('toolA', seen), toolB: mkTool('toolB', seen) } }, requestContext: rc(), maxSteps: 6, toolCallConcurrency: 1 };
    const s1 = await A.agent.stream(script([{ parallel: [{ name: 'toolA', args: { x: '1' } }, { name: 'toolB', args: { x: '2' } }] }]), { runId: 'run-p5', ...base } as never);
    const r1 = await drain(s1 as never);
    const after1 = [...seen];
    const s2 = await A.agent.resumeStream({ decision: 'allow' }, { runId: 'run-p5', toolCallId: r1.suspended?.toolCallId, ...base } as never);
    const r2 = await drain(s2 as never);
    const after2 = [...seen];
    let r3: Awaited<ReturnType<typeof drain>> | null = null;
    if (r2.suspended) {
      const s3 = await A.agent.resumeStream({ decision: 'allow' }, { runId: 'run-p5', toolCallId: r2.suspended.toolCallId, ...base } as never);
      r3 = await drain(s3 as never);
    }
    const reqTools = llm.requests.filter((x) => x.body.stream).slice(-3).map((x) => ((x.body.messages as { role: string }[]).filter((m) => m.role === 'tool').length));
    console.log('P5. 同一步兩個：', JSON.stringify({ 第一次暫停: r1.suspended?.toolName, 那時工具看到: after1, 接回後: { 暫停: r2.suspended?.toolName, 事件: r2.types, 工具看到: after2 }, 第三段: r3 && { 事件: r3.types, 回答: r3.text.slice(0, 50) }, 最後請求的tool訊息數: reqTools }));
  });
});
