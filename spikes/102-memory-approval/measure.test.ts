// 技術驗證 102：長期記憶的工具（Mastra 的 updateWorkingMemory）能不能走執行前確認（requireToolApproval）
// 只看機制，不看模型行為：本機假模型直接呼叫 updateWorkingMemory；真的 Mastra＋LibSQL、App 的 MastraService＋ChatQueue。
// App 的程式不動：把 Confirmations.gate 換成「updateWorkingMemory 一律要問」，其他照原本的。
// 量：① 會不會跳卡 ② 允許後記憶有沒有寫進去 ③ 拒絕後有沒有寫 ④ Agent 重新啟動後找得回卡、允許後寫進去 ⑤ 卡上的參數（記憶的全文）
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/102-memory-approval/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { Confirmations } from '../../packages/core/src/approval.js';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/102-memory-approval';
const KEY = 'spike-key-102';
const WM = 'updateWorkingMemory';
let llm: FakeLlm;
let root: string;
const out: Record<string, unknown> = {};

// 改 gate：記憶工具要問，其他照原本的
const origGate = Confirmations.prototype.gate;
Confirmations.prototype.gate = function (threadId, allow, describe) {
  const g = origGate.call(this, threadId, allow, describe);
  return async (c) => (c.toolName === WM ? true : g(c));
};

beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY, models: ['fake-model'] });
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike102-'));
});
afterAll(async () => {
  await llm.close();
  fs.writeFileSync(path.join(DIR, 'out.json'), `${JSON.stringify(out, null, 2)}\n`);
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

function setup(dataDir: string) {
  const svc = new MastraService({ dataDir });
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
    maxSteps: 4,
    nickname: '',
    assistantName: '',
    folders: [],
    appDataDir: path.join(dataDir, 'app'),
    ...over,
  });
  const until = async (ok: () => boolean, ms = 15_000) => {
    for (let t = 0; t < ms && !ok(); t += 25) await new Promise((r) => setTimeout(r, 25));
    return ok();
  };
  const of = (runId: string) => events.filter((e) => e.runId === runId);
  const asks = (runId: string) => of(runId).filter((e) => e.type === 'approvalRequired');
  const finished = (runId: string) => until(() => of(runId).some((e) => e.type === 'finish'));
  return { svc, q, args, until, of, asks, finished };
}
const remember = (text: string) => `TOOLCALLS ${JSON.stringify([{ name: WM, args: { memory: text } }])}`;

it('① 跳卡 ② 允許後寫進去', async () => {
  const s = setup(path.join(root, 'allow'));
  const r = s.q.send(s.args({ text: remember('- 住台北') }));
  const asked = await s.until(() => s.asks(r.runId).length === 1);
  out['①跳卡'] = asked;
  out['⑤卡'] = s.asks(r.runId)[0];
  expect(asked).toBe(true);
  expect(await s.svc.getMemory('me')).toBe('');
  s.q.respond(r.runId, { decision: 'allow' });
  expect(await s.finished(r.runId)).toBe(true);
  out['②允許後的記憶'] = await s.svc.getMemory('me');
  out['②工具結果'] = s.of(r.runId).find((e) => e.type === 'toolResult');
  out['②重開對話看到的'] = await s.svc.getThread(r.threadId, 'me');
});

it('③ 拒絕後沒寫', async () => {
  const s = setup(path.join(root, 'deny'));
  const r = s.q.send(s.args({ text: remember('- 住高雄') }));
  await s.until(() => s.asks(r.runId).length === 1);
  s.q.respond(r.runId, { decision: 'deny' });
  expect(await s.finished(r.runId)).toBe(true);
  out['③拒絕後的記憶'] = await s.svc.getMemory('me');
});

it('④ Agent 重新啟動後找得回卡、允許後寫進去', async () => {
  const data = path.join(root, 'restart');
  const s = setup(data);
  const r = s.q.send(s.args({ text: remember('- 住台中') }));
  await s.until(() => s.asks(r.runId).length === 1);
  await new Promise((x) => setTimeout(x, 300));
  const lastSeq = s.of(r.runId).at(-1)!.seq;
  const s2 = setup(data);
  const found = await s2.svc.suspendedRuns();
  out['④找回的卡'] = found;
  if (found.length) {
    s2.q.adopt(found[0]!);
    s2.q.respond(r.runId, { decision: 'allow' }, s2.args({ threadId: r.threadId }), lastSeq);
    out['④接回完成'] = await s2.finished(r.runId);
  }
  out['④允許後的記憶'] = await s2.svc.getMemory('me');
});
