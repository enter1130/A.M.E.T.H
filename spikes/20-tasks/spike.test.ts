// 技術驗證 20：任務第二版（09 §19 決定 ⑥）
// 第 1 段（假 LLM，不連外）：任務執行的對話先建好（固定標題「名稱（12/1）」、metadata 記任務 ID），用正式的 MastraService 跑一次回答：
//   Mastra 自動產生標題會不會蓋掉、metadata 還在不在、清單上的標題
// 第 2 段（REAL=1 才跑，公司的 gemma 3 次，每次只跑到叫工具為止）：createReminder（正式的）＋ createTask（打算的參數）
//   「每週五下午 4 點幫我整理週報，做完通知我」→ createTask、每週、星期五、16:00、讓助理做事
//   「明天早上 9 點提醒我開會」→ 還是用 createReminder
//   「每個工作日早上 9 點提醒我打卡」→ createTask、工作日、09:00、只提醒
// 執行：在專案根目錄 npx vitest run --config spikes/20-tasks/vitest.config.ts（加 REAL=1 跑第 2 段）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '@mastra/core/agent';
import { createTool } from '@mastra/core/tools';
import { expect, it } from 'vitest';
import { z } from 'zod';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { startFakeLlm } from '../../packages/shared/src/node/fake-llm.js';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService, runInstructions } from '../../packages/core/src/mastra-service.js';
import { createTaskTools } from '../../packages/tools/src/tasks.js';

it('第 1 段：任務的對話先建好，標題不被蓋掉、metadata 還在', { timeout: 60_000 }, async () => {
  const llm = await startFakeLlm({ key: 'k', models: ['fake-model'] });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tasks-spike-'));
  try {
    const svc = new MastraService({ dataDir: tmp });
    const events: ChatEvent[] = [];
    const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
      runner: svc.runner,
      describe: () => ({ provider: 'x', model: 'x' }),
    });
    const cfg: LlmConfig = { kind: 'openai-compatible', providerName: '假', model: 'fake-model', url: llm.url, apiKey: 'k', vision: false, reasoning: false };
    // Main 時間到：先建對話（固定標題、任務 ID），再照 chat.send 送出任務的指令
    const threadId = 'thread-task-1';
    await svc.memory.createThread({
      threadId,
      resourceId: 'p1',
      title: '整理週報（12/1）',
      metadata: { taskId: 'task-abc' },
    });
    const r = q.send({ threadId, text: '整理這週的週報', resourceId: 'p1', llm: cfg, maxSteps: 5, nickname: '', folders: [], appDataDir: tmp } as AgentChatSendArgs);
    for (let i = 0; i < 400 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++)
      await new Promise((x) => setTimeout(x, 50));
    const t = await svc.memory.getThreadById({ threadId });
    const list = await svc.listThreads('p1');
    console.log('跑完後：', JSON.stringify({ 標題: t?.title, metadata: t?.metadata, 清單: list.map((x) => x.title) }));
    expect(events.some((e) => e.runId === r.runId && e.type === 'finish')).toBe(true);
    expect(t?.title).toBe('整理週報（12/1）');
    expect((t?.metadata as Record<string, unknown>)?.taskId).toBe('task-abc');
    expect(list[0]?.title).toBe('整理週報（12/1）');
  } finally {
    await llm.close();
  }
});

it.runIf(process.env.REAL === '1')('第 2 段：gemma 叫 createTask / createReminder 的參數', { timeout: 240_000 }, async () => {
  const env = Object.fromEntries(
    fs
      .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim().replace(/^"|"$/g, '')]),
  );
  let url = String(env.MODEL_URL).replace(/\/+$/, '');
  if (!/\/v1$/.test(url)) url += '/v1';

  // 正式的提醒工具（Main 用假的）
  const reminders = createTaskTools({ signal: new AbortController().signal, ask: async () => 'allow', request: async () => ({ ok: true }) });
  // 打算的 createTask：參數攤平（gemma 比較好填），確認卡用假的
  const createTask = createTool({
    id: 'createTask',
    description:
      '建立重複的任務，或讓助理到時候做一件事（單次提醒用 createReminder）。App 會跳出確認卡讓使用者修改、按「建立」，你直接呼叫即可。',
    inputSchema: z.object({
      name: z.string().describe('任務名稱，簡短'),
      schedule: z.enum(['once', 'daily', 'weekdays', 'weekly', 'monthly', 'manual']).describe('什麼時候：單次、每天、工作日、每週、每月、手動'),
      time: z.string().describe('時間 HH:mm；單次用 2026-12-05T16:00'),
      weekdays: z.array(z.number().int().min(0).max(6)).optional().describe('每週的星期幾，0 是星期日'),
      monthDay: z.number().int().min(1).max(31).optional().describe('每月幾號'),
      action: z.enum(['remind', 'run']).describe('remind：只提醒；run：讓助理做事'),
      text: z.string().describe('提醒的內容，或要助理做的事'),
      notify: z.boolean().optional().describe('做完要不要通知'),
    }),
    execute: async () => ({ ok: true }),
  });
  const agent = new Agent({
    id: 'spike-tasks',
    name: 'spike-tasks',
    instructions: runInstructions('', new Date(), false),
    model: { id: `custom/${env.MODEL_ID}`, url, apiKey: env.API_KEY } as never,
    tools: { ...reminders, createTask },
  });

  const ask = async (q: string) => {
    const calls: { tool: string; args: Record<string, unknown> }[] = [];
    const s = await agent.stream(q, { maxSteps: 1 });
    for await (const c of s.fullStream) if (c.type === 'tool-call') calls.push({ tool: c.payload.toolName, args: c.payload.args as Record<string, unknown> });
    console.log(`\n問：${q}\n  ${JSON.stringify(calls)}`);
    return calls[0];
  };
  const a = await ask('每週五下午 4 點幫我整理週報，做完通知我');
  const b = await ask('明天早上 9 點提醒我開會');
  const c = await ask('每個工作日早上 9 點提醒我打卡');
  const ok = {
    A: a?.tool === 'createTask' && a.args.schedule === 'weekly' && JSON.stringify(a.args.weekdays) === '[5]' && a.args.time === '16:00' && a.args.action === 'run',
    B: b?.tool === 'createReminder',
    C: c?.tool === 'createTask' && c.args.schedule === 'weekdays' && c.args.time === '09:00' && c.args.action === 'remind',
  };
  console.log('\n結果：', JSON.stringify(ok));
  expect(ok).toEqual({ A: true, B: true, C: true });
});
