// 確認機制（09 §21）：Mastra 原生的暫停 / 接回，整條走過（真的 Mastra＋LibSQL，LLM 是本機的假伺服器）
// 暫停中不算結束、同一個對話排隊；允許後接著完成；按停止；Agent 重新啟動後找回來接著跑；暫停中資料庫沒有金鑰；對話紀錄合成一則；
// 回答的時間和決定記在紀錄裡，暫停中暫存在對話 metadata、重開接回後接著記（2026-12-02）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, ThreadMessage } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { ChatQueue } from './chat-queue.js';
import { MastraService, mergeSameRun } from './mastra-service.js';

const KEY = 'flow-key-SECRET-41d7';
let llm: FakeLlm;
let root: string;

beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY, models: ['fake-model'] });
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-'));
});
afterAll(async () => {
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

/** 對話 metadata 裡暫存的時間（暫停中才有） */
const pendingOf = async (svc: MastraService, threadId: string) => {
  const mem = (
    svc as unknown as {
      memory: { getThreadById(a: { threadId: string }): Promise<{ metadata?: Record<string, unknown> } | null> };
    }
  ).memory;
  return Object.keys(((await mem.getThreadById({ threadId }))?.metadata?.pendingTiming as object | undefined) ?? {});
};

/** 一套：資料夾（白名單）、MastraService（資料庫在 dataDir）、佇列 */
function setup(dataDir: string, docs: string) {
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
    maxSteps: 6,
    nickname: '',
    assistantName: '',
    folders: [docs],
    appDataDir: path.join(dataDir, 'app'),
    ...over,
  });
  const until = async (ok: () => boolean, ms = 15_000) => {
    for (let t = 0; t < ms && !ok(); t += 25) await new Promise((r) => setTimeout(r, 25));
    return ok();
  };
  const of = (runId: string) => events.filter((e) => e.runId === runId);
  const label = (e: ChatEvent) => (e.type === 'state' ? 'state:' + e.state : e.type);
  return { svc, q, events, args, until, of, label };
}

/** 建資料夾：Workspace 原生的 mkdir（09 §24），路徑是樹裡的（授權資料夾掛在 /資料夾名稱） */
const MKDIR = 'mastra_workspace_mkdir';
const mkdirCall = (docs: string, name: string) =>
  `TOOLCALLS ${JSON.stringify([{ name: MKDIR, args: { path: `/${path.basename(docs)}/${name}` } }])}`;

describe('暫停等確認、接回（09 §21）', () => {
  it('暫停中：不送「結束」、同一個對話後面的排隊、不算進行中；允許後接著完成，排隊的接著開始', async () => {
    const data = path.join(root, 'a');
    const docs = path.join(root, 'a-docs');
    fs.mkdirSync(docs, { recursive: true });
    const s = setup(data, docs);
    const target = path.join(docs, '週報');
    const r = s.q.send(s.args({ text: mkdirCall(docs, '週報') }));
    expect(await s.until(() => s.of(r.runId).some((e) => e.type === 'approvalRequired'))).toBe(true);
    await new Promise((x) => setTimeout(x, 200));
    expect(s.of(r.runId).map(s.label)).toEqual([
      'start',
      'state:thinking',
      'state:usingTool',
      'toolCall',
      'state:awaitingApproval',
      'approvalRequired',
    ]);
    const ask = s.of(r.runId).find((e) => e.type === 'approvalRequired');
    // 等級跟著事件（建資料夾是需確認：卡片有「一律允許」）
    expect(ask).toMatchObject({ toolName: MKDIR, reason: expect.stringContaining('建立資料夾'), level: 'confirm' });
    expect(s.q.activeCount).toBe(0);
    expect(s.q.parkedRuns()).toEqual([
      { runId: r.runId, threadId: r.threadId, toolCallId: (ask as { toolCallId: string }).toolCallId },
    ]);
    // 同一個對話再送：排隊
    const r2 = s.q.send(s.args({ text: '你好', threadId: r.threadId }));
    expect(s.of(r2.runId).map(s.label)).toEqual(['start', 'state:queued']);
    expect(fs.existsSync(target)).toBe(false);

    expect(s.q.respond(r.runId, { decision: 'allow' })).toBe(true);
    expect(await s.until(() => s.of(r.runId).some((e) => e.type === 'finish'))).toBe(true);
    const after = s.of(r.runId).slice(6).map(s.label);
    expect(after.slice(0, 2)).toEqual(['userResponded', 'state:usingTool']);
    expect(after).toContain('toolResult');
    expect(after.slice(-2)).toEqual(['state:done', 'finish']);
    // 流水號接著算、同一個回答 ID
    const seqs = s.of(r.runId).map((e) => e.seq);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    expect(fs.existsSync(target)).toBe(true);
    expect(await s.until(() => s.of(r2.runId).some((e) => e.type === 'finish'))).toBe(true);
    expect(await s.svc.suspendedRuns()).toEqual([]);

    // 對話紀錄：暫停前、接回後兩則合成一則（裡面有那一步和最後的文字）
    const msgs = await s.svc.getThread(r.threadId, 'me');
    const answers = msgs.filter((m) => m.role === 'assistant');
    expect(answers).toHaveLength(2); // 這個回答一則、排隊的「你好」一則
    expect(answers[0]!.parts?.some((p) => p.type === 'tool' && p.toolName === MKDIR)).toBe(true);
    expect(answers[0]!.text).toContain('工具都做完了');
    // 時間和決定記在紀錄裡（重開 App 後還在）：那一步的秒數含等確認的時間、按了允許；回答結束後暫存的拿掉
    const callId = (ask as { toolCallId: string }).toolCallId;
    expect(answers[0]!.timing?.steps?.[callId]).toMatchObject({ decided: 'allow', sec: expect.any(Number) });
    expect(answers[0]!.timing!.steps![callId]!.sec!).toBeGreaterThanOrEqual(0.2);
    expect(answers[0]!.timing!.steps![callId]!.stopped).toBeUndefined();
    expect(await pendingOf(s.svc, r.threadId)).toEqual([]);
  });

  it('暫停中按停止：以「已停止」結束，沒有執行，資料庫不留暫停的狀態', async () => {
    const data = path.join(root, 'b');
    const docs = path.join(root, 'b-docs');
    fs.mkdirSync(docs, { recursive: true });
    const s = setup(data, docs);
    const target = path.join(docs, '不要建');
    const r = s.q.send(s.args({ text: mkdirCall(docs, '不要建') }));
    await s.until(() => s.of(r.runId).some((e) => e.type === 'approvalRequired'));
    expect(s.q.stop(r.runId)).toBe(true);
    expect(await s.until(() => s.of(r.runId).some((e) => e.type === 'finish'))).toBe(true);
    expect(s.of(r.runId).at(-1)).toMatchObject({ type: 'finish', reason: 'stopped' });
    // 停止不送「使用者已回覆」（04 §7）
    expect(s.of(r.runId).some((e) => e.type === 'userResponded')).toBe(false);
    expect(fs.existsSync(target)).toBe(false);
    expect(await s.svc.suspendedRuns()).toEqual([]);
    // 紀錄：那一步有秒數（工具回「使用者已停止」，跟進行中顯示的一樣），沒有決定（停止不算回覆）
    const answer = (await s.svc.getThread(r.threadId, 'me')).find((m) => m.role === 'assistant');
    const step = Object.values(answer?.timing?.steps ?? {})[0];
    expect(step).toMatchObject({ sec: expect.any(Number) });
    expect(step?.decided).toBeUndefined();
  });

  it('Agent 重新啟動：找得到暫停中的回答（含確認卡要的內容），放回佇列；回覆後接著完成，流水號接著算；暫停中資料庫沒有金鑰', async () => {
    const data = path.join(root, 'c');
    const docs = path.join(root, 'c-docs');
    fs.mkdirSync(docs, { recursive: true });
    const target = path.join(docs, '重開後');
    const s1 = setup(data, docs);
    const r = s1.q.send(s1.args({ text: mkdirCall(docs, '重開後') }));
    await s1.until(() => s1.of(r.runId).some((e) => e.type === 'approvalRequired'));
    await new Promise((x) => setTimeout(x, 300));
    const lastSeq = s1.of(r.runId).at(-1)!.seq;

    // 暫停中：資料夾裡的每個檔案都找不到金鑰（技術驗證 21 P1）
    const hits = fs
      .readdirSync(data)
      .filter((f) => fs.statSync(path.join(data, f)).isFile())
      .filter((f) => fs.readFileSync(path.join(data, f)).includes(Buffer.from(KEY)));
    expect(hits).toEqual([]);

    // 重新啟動：新的一套（同一個資料庫）
    // 暫停中：記到一半的時間存在對話 metadata
    expect(await pendingOf(s1.svc, r.threadId)).toEqual([r.runId]);
    const s2 = setup(data, docs);
    const found = await s2.svc.suspendedRuns();
    expect(found).toEqual([
      {
        runId: r.runId,
        threadId: r.threadId,
        resourceId: 'me',
        toolCallId: expect.any(String),
        toolName: MKDIR,
        args: expect.objectContaining({ path: '/c-docs/重開後' }),
        reason: expect.stringContaining('建立資料夾'),
        // 卡片的種類跟著存（App 重開還原的卡也知道有沒有「一律允許」）
        level: 'confirm',
        suspendedAt: expect.any(String),
      },
    ]);
    // 跟 App 一樣：Agent 啟動時 adopt（不知道流水號），使用者回覆時 Main 帶上手上最後的流水號
    s2.q.adopt({ runId: r.runId, threadId: r.threadId, toolCallId: found[0]!.toolCallId });
    expect(s2.q.respond(r.runId, { decision: 'allow' }, s2.args({ threadId: r.threadId }), lastSeq)).toBe(true);
    expect(await s2.until(() => s2.of(r.runId).some((e) => e.type === 'finish'))).toBe(true);
    expect(s2.of(r.runId)[0]).toMatchObject({ type: 'userResponded', seq: lastSeq + 1 });
    expect(s2.of(r.runId).at(-1)).toMatchObject({ type: 'finish', reason: 'complete' });
    expect(fs.existsSync(target)).toBe(true);
    expect(await s2.svc.suspendedRuns()).toEqual([]);
    // 重新啟動後接著記：那一步從重開前開始算（含暫停的時間）、按了允許；暫存的拿掉
    const answer = (await s2.svc.getThread(r.threadId, 'me')).find((m) => m.role === 'assistant');
    const step = answer?.timing?.steps?.[found[0]!.toolCallId];
    expect(step).toMatchObject({ decided: 'allow' });
    expect(step!.sec!).toBeGreaterThanOrEqual(0.3);
    expect(await pendingOf(s2.svc, r.threadId)).toEqual([]);
  });
});

describe('對話紀錄合成一則（09 §21 決定 ⑤）', () => {
  const a = (id: string, over: Partial<ThreadMessage> = {}): ThreadMessage => ({
    id,
    role: 'assistant',
    text: '',
    createdAt: '2026-12-02T00:00:00.000Z',
    ...over,
  });
  it('同一個回答 ID 的連續回答合成一則：照順序接起來，id 用後面那則；不同 ID、中間有提問的不合', () => {
    const tool = { type: 'tool' as const, toolCallId: 'c1', toolName: MKDIR, args: {}, isError: false };
    const out = mergeSameRun(
      [
        { id: 'u1', role: 'user', text: '建資料夾', createdAt: '2026-12-02T00:00:00.000Z' },
        a('m1', { parts: [tool], taskCard: { id: 't1', name: '週報', prompt: 'x' } }),
        a('m2', { text: '好了' }),
        { id: 'u2', role: 'user', text: '謝謝', createdAt: '2026-12-02T00:01:00.000Z' },
        a('m3', { text: '不客氣' }),
      ],
      ['', 'run-1', 'run-1', '', 'run-2'],
    );
    expect(out.map((m) => m.id)).toEqual(['u1', 'm2', 'u2', 'm3']);
    expect(out[1]).toMatchObject({
      text: '好了',
      parts: [tool, { type: 'text', text: '好了' }],
      taskCard: { name: '週報' },
    });
  });
});
