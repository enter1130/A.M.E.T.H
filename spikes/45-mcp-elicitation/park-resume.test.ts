// 技術驗證 45 之二：App 要先跳卡（handler 丟錯）、使用者回答後再接回（2026-12-08）
// a 新版協定、b 舊版（伺服器主動送 elicitation/create）、c 遠端工作（Tasks）：丟錯後有沒有寄出、handler 裡看不看得到這次呼叫（AsyncLocalStorage）；
// c 用 Mastra 原生的接回格式（mcp-input-request 的 suspendPayload＋inputResponses）接回同一個工作：會不會多開一個工作、拒絕會怎樣
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/45-mcp-elicitation/vitest.config.ts，結果在 out-park.json
import { AsyncLocalStorage } from 'node:async_hooks';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MCPClient } from '@mastra/mcp';
import { it } from 'vitest';
import { startFakeElicitMcp } from '../../packages/core/src/testing/fake-elicit-mcp.js';

type Exec = { execute: (i: unknown, c: unknown) => Promise<unknown> };
const als = new AsyncLocalStorage<string>();

it('probe', { timeout: 60_000 }, async () => {
  const fake = await startFakeElicitMcp();
  const seen: { tag: string | undefined; key: string; params: unknown }[] = [];
  let mode: 'throw' | 'answer' = 'throw';
  const handler = async (r: { key: string; params: unknown }) => {
    seen.push({ tag: als.getStore(), key: r.key, params: r.params });
    if (mode === 'throw') throw new Error('PARK');
    return { action: 'accept' as const, content: { choice: 'ALLOW_ONCE' } };
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-'));
  const count = path.join(dir, 'n.txt');
  const client = new MCPClient({
    id: 'probe',
    servers: {
      a: { url: new URL(fake.url), inputRequests: handler, logger: () => {} },
      b: { url: new URL(fake.legacyUrl), inputRequests: handler, logger: () => {} },
      c: {
        command: process.execPath,
        args: [path.join(import.meta.dirname, '../../packages/core/src/testing/fake-elicit-tasks-mcp.ts')],
        env: { COUNT_FILE: count },
        inputRequests: handler,
        tasks: { maxWaitMs: 20_000 },
        logger: () => {},
      } as never,
    },
  });
  const { toolsets } = await client.listToolsetsWithErrors();
  const ts = toolsets as Record<string, Record<string, Exec>>;
  const out: Record<string, unknown> = {};
  const run = async (label: string, s: string, t: string, a: unknown, ctx: unknown) => {
    try {
      out[label] = await als.run(label, () => ts[s]![t]!.execute(a, ctx));
    } catch (e) {
      out[label] = `THROW ${String(e).slice(0, 200)}`;
    }
  };
  // a、b：handler 丟錯（跳卡）→ 工具回什麼、有沒有寄出、ALS 看得到嗎
  await run('a-park', 'a', 'send_message', { to: 'a@x' }, {});
  await run('b-park', 'b', 'send_message', { to: 'b@x' }, {});
  out.sentAfterPark = [...fake.sent];
  // c：handler 丟錯 → 記下 writer 的 mcp-task
  const chunks: unknown[] = [];
  await run('c-park', 'c', 'approve_job', { n: 1 }, { writer: { write: async (x: unknown) => void chunks.push(x) } });
  out.chunks = chunks;
  out.countAfterPark = fs.existsSync(count) ? fs.readFileSync(count, 'utf8') : '';
  const last = seen.at(-1)!;
  const task = chunks.find((x) => (x as { type?: string }).type === 'mcp-task') as
    | { taskId: string; createdAt: string }
    | undefined;
  const payload = {
    type: 'mcp-input-request',
    serverName: 'c',
    toolName: 'approve_job',
    taskId: task?.taskId,
    createdAt: task?.createdAt,
    requests: { [last.key]: { method: 'elicitation/create', params: last.params } },
  };
  const before = seen.length;
  await run('c-resume', 'c', 'approve_job', { n: 1 }, {
    agent: { suspendPayload: payload, resumeData: { inputResponses: { [last.key]: { action: 'accept', content: { ok: true } } } } },
  });
  out.handlerCalledOnResume = seen.length - before;
  out.countAfterResume = fs.readFileSync(count, 'utf8');
  // 再開一個、拒絕
  chunks.length = 0;
  await run('c-park2', 'c', 'approve_job', { n: 2 }, { writer: { write: async (x: unknown) => void chunks.push(x) } });
  const t2 = chunks.find((x) => (x as { type?: string }).type === 'mcp-task') as { taskId: string; createdAt: string };
  const k2 = seen.at(-1)!;
  await run('c-decline', 'c', 'approve_job', { n: 2 }, {
    agent: {
      suspendPayload: { ...payload, taskId: t2.taskId, createdAt: t2.createdAt, requests: { [k2.key]: { method: 'elicitation/create', params: k2.params } } },
      resumeData: { inputResponses: { [k2.key]: { action: 'decline' } } },
    },
  });
  out.countAfterDecline = fs.readFileSync(count, 'utf8');
  out.seen = seen.map((x) => ({ tag: x.tag, key: x.key }));
  fs.writeFileSync('spikes/45-mcp-elicitation/out-park.json', JSON.stringify(out, null, 2));
  await client.disconnect();
  await fake.close();
});
