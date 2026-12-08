// 技術驗證 49：回答做到一半 App 被關掉，Mastra 原生能不能找出來（2026-12-08）
// 起因：使用者開發時重開 App，打斷了回答；重開後那則回答停在最後一步，看起來像卡住。使用者：有原生的最好
// 候選：Mastra 1.86 的 agent.listActiveRuns()（列出資料庫裡還是 running 的回答，型別說明是給 durable agent 的）；
//   對照 App 現在用的 listSuspendedRuns()
// 做法：子程序（child.mjs）用一般的 agent.stream 開始回答，做到一半直接結束程序；再用同一個資料庫開一個新的 Agent 看
//   text：回答文字到一半；tool：工具執行中；done：正常做完（對照）；suspend：停在等確認（對照）
// 只用假模型（不連網）。執行：PowerShell，專案根目錄 npx vitest run -c spikes/49-interrupted-run/vitest.config.ts，結果在 out.json
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';

const DIR = 'spikes/49-interrupted-run';
const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync(`${DIR}/out.json`, JSON.stringify(out, null, 2)));

let fake: FakeLlm;
let db: string;
beforeAll(async () => {
  fake = await startFakeLlm({ models: ['fake-model'] });
  db = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'spike49-')), 'a.db').replace(/\\/g, '/');
});
afterAll(async () => fake?.close());

it('子程序做到一半被結束 → 新的 Agent 看得到什麼', async () => {
  const child: Record<string, string> = {};
  for (const mode of ['text', 'tool', 'done', 'suspend', 'step', 'text-per', 'step-per']) {
    // 非同步等子程序（同步的話假模型在同一個程序裡回不了）
    child[mode] = await new Promise<string>((resolve) => {
      const p = spawn(process.execPath, [`${DIR}/child.mjs`, fake.url, db, mode]);
      let so = '';
      let se = '';
      p.stdout.on('data', (d: Buffer) => (so += d.toString()));
      p.stderr.on('data', (d: Buffer) => (se += d.toString()));
      const t = setTimeout(() => p.kill(), 30_000);
      p.on('exit', (code) => {
        clearTimeout(t);
        resolve(`exit ${code}：${so.trim()} ${se.trim().slice(0, 200)}`);
      });
    });
  }
  out.child = child;

  const storage = new LibSQLStore({ id: 's49', url: 'file:' + db });
  const memory = new Memory({ storage, options: { generateTitle: false } });
  const agent = new Agent({
    id: 'assistant',
    name: 'assistant',
    instructions: '測試',
    model: { id: 'custom/fake-model', url: fake.url, apiKey: 'none' },
    memory,
  });
  agent.__setLogger(noopLogger);
  const a = new Mastra({ agents: { assistant: agent }, storage, logger: noopLogger }).getAgent('assistant');

  out.listActiveRuns = await a.listActiveRuns().catch((e: Error) => `錯誤：${e.message}`);
  out.listSuspendedRuns = await a
    .listSuspendedRuns()
    .then((r) => r.runs.map((x) => ({ runId: x.runId, threadId: x.threadId })))
    .catch((e: Error) => `錯誤：${e.message}`);
  // 資料庫裡的 workflow 紀錄（listActiveRuns 讀的地方）
  const wf = await storage.getStore('workflows');
  out.workflowRuns = await wf
    ?.listWorkflowRuns({})
    .then((r) =>
      r.runs.map((x) => ({
        workflow: x.workflowName,
        runId: x.runId,
        status: (x.snapshot as { status?: string } | string)?.toString?.() === '[object Object]'
          ? (x.snapshot as { status?: string }).status
          : typeof x.snapshot,
      })),
    )
    .catch((e: Error) => `錯誤：${e.message}`);
  // 被打斷的那筆紀錄裡有什麼：對話 ID、提問找不找得到
  const exec = await wf?.getWorkflowRunById({ runId: 'run-step-per', workflowName: 'executionWorkflow' });
  const execSnap = JSON.stringify(exec ?? {});
  out.execRow = { hasThreadId: execSnap.includes('t-step-per'), hasQuestion: execSnap.includes('TOOLCALLS'), bytes: execSnap.length };
  const row = await wf?.getWorkflowRunById({ runId: 'run-text', workflowName: 'agentic-loop' });
  const snap = JSON.stringify(row ?? {});
  out.interruptedRow = {
    keys: Object.keys(row ?? {}),
    resourceId: (row as { resourceId?: string } | null)?.resourceId,
    hasThreadId: snap.includes('t-text'),
    hasQuestion: snap.includes('第一題'),
    hasPartialAnswer: snap.includes('這是一段很長'),
    bytes: snap.length,
  };
  // 每個對話存了什麼
  const threads: Record<string, string[]> = {};
  for (const mode of ['text', 'tool', 'done', 'suspend', 'step', 'text-per', 'step-per']) {
    const { messages } = await memory.recall({ threadId: `t-${mode}`, resourceId: 'r' });
    threads[mode] = messages.map((m) => {
      const parts = (m.content as { parts?: { type: string; text?: string }[] }).parts ?? [];
      return `${m.role}：${parts.map((p) => (p.type === 'text' ? (p.text ?? '').slice(0, 15) : `[${p.type}]`)).join(' ')}`;
    });
  }
  out.threads = threads;
});
