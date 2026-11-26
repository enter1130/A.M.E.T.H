// MastraService 的整合測試：真的 Mastra＋LibSQL，LLM 是本機的假伺服器（不連外部）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { FAKE_REPLY, FAKE_TITLE, startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { ChatQueue } from './chat-queue.js';
import { MastraService, pickTestModel, plainText } from './mastra-service.js';

const KEY = 'corp-key-ZX81';
let llm: FakeLlm;
let svc: MastraService;
let dir: string;

beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY, models: ['fake-model', 'other-model'] });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-'));
  svc = new MastraService({ dataDir: dir, debugTools: true });
});
afterAll(async () => {
  await llm.close();
});

const cfg = (over: Partial<LlmConfig> = {}): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: '假伺服器',
  model: 'fake-model',
  url: llm.url,
  apiKey: KEY,
  vision: false,
  reasoning: false,
  ...over,
});

/** 送出一則，等到「結束」，回傳這次的事件 */
function makeQueue() {
  const events: ChatEvent[] = [];
  const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const send = async (text: string, over: Partial<AgentChatSendArgs> = {}, stopAfterMs?: number) => {
    const r = q.send({ text, resourceId: 'me', llm: cfg(), maxSteps: 20, nickname: '小明', ...over });
    if (stopAfterMs) setTimeout(() => q.stop(r.runId), stopAfterMs);
    for (let i = 0; i < 400 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++)
      await new Promise((x) => setTimeout(x, 50));
    return { ...r, ev: events.filter((e) => e.runId === r.runId) };
  };
  return { send };
}

const label = (e: ChatEvent) => (e.type === 'state' ? 'state:' + e.state : e.type);

describe('MastraService（假 LLM 伺服器）', () => {
  it('一般回答：事件順序、標題、清單、紀錄；時間和稱呼有附上但不存進紀錄', async () => {
    const { send } = makeQueue();
    const r = await send('你好');
    const l = r.ev.map(label);
    expect(l.slice(0, 2)).toEqual(['start', 'state:thinking']);
    expect(l.slice(-2)).toEqual(['state:done', 'finish']);
    expect(
      r.ev
        .filter((e) => e.type === 'text')
        .map((e) => (e.type === 'text' ? e.text : ''))
        .join(''),
    ).toBe(FAKE_REPLY);
    expect(r.ev.every((e, i) => e.seq === i + 1)).toBe(true);

    const list = await svc.listThreads('me');
    const t = list.find((x) => x.id === r.threadId);
    expect(t).toMatchObject({ title: FAKE_TITLE, preview: FAKE_REPLY, provider: '假伺服器', model: 'fake-model' });

    const msgs = await svc.getThread(r.threadId, 'me');
    expect(msgs.map((m) => [m.role, m.text])).toEqual([
      ['user', '你好'],
      ['assistant', FAKE_REPLY],
    ]);
    const req = llm.requests.filter((x) => x.body.stream).at(-1)!;
    expect(req.auth).toBe(`Bearer ${KEY}`);
    const sys = JSON.stringify((req.body.messages as { role: string }[]).filter((m) => m.role === 'system'));
    expect(sys).toContain('現在時間');
    expect(sys).toContain('小明');
  });

  it('同一個對話接著問：LLM 看得到前面的內容', async () => {
    const { send } = makeQueue();
    const a = await send('第一句');
    await send('第二句', { threadId: a.threadId });
    const req = llm.requests.filter((x) => x.body.stream).at(-1)!;
    expect(JSON.stringify(req.body.messages)).toContain('第一句');
    expect((await svc.getThread(a.threadId, 'me')).length).toBe(4);
  });

  it('停止：部分回答保留，標記已停止', async () => {
    const { send } = makeQueue();
    const r = await send('請慢慢回答', {}, 400);
    expect(r.ev.map(label).slice(-2)).toEqual(['state:stopped', 'finish']);
    const fin = r.ev.at(-1);
    expect(fin?.type === 'finish' && fin.reason).toBe('stopped');
    const msgs = await svc.getThread(r.threadId, 'me');
    const last = msgs.at(-1)!;
    expect(last).toMatchObject({ role: 'assistant', stopped: true });
    expect(last.text.length).toBeGreaterThan(0);
    expect(last.text).not.toContain('（已停止）');
  });

  it('步數上限：結束原因 stepLimit，狀態完成', async () => {
    const { send } = makeQueue();
    const r = await send('TOOLLOOP', { maxSteps: 3 });
    const fin = r.ev.at(-1);
    expect(fin?.type === 'finish' && fin.reason).toBe('stepLimit');
    expect(r.ev.at(-2)).toMatchObject({ type: 'state', state: 'done' });
    expect(r.ev.filter((e) => e.type === 'toolCall')).toHaveLength(3);
  });

  it('Key 錯誤：分類 apiKey，事件裡沒有 Key', async () => {
    const { send } = makeQueue();
    const wrong = 'wrong-key-QQ7';
    const r = await send('你好', { llm: cfg({ apiKey: wrong }) });
    const err = r.ev.find((e) => e.type === 'error');
    expect(err).toMatchObject({ category: 'apiKey', retryable: false });
    expect(JSON.stringify(r.ev)).not.toContain(wrong);
    expect(r.ev.at(-1)).toMatchObject({ type: 'finish', reason: 'error' });
    // 出錯的回答在紀錄裡也看得出錯誤
    const msgs = await svc.getThread(r.threadId, 'me');
    expect(msgs.at(-1)?.error?.category).toBe('apiKey');
  });

  it('模型不存在（404）：分類 modelConfig', async () => {
    const { send } = makeQueue();
    const r = await send('你好', { llm: cfg({ model: 'err-404' }) });
    expect(r.ev.find((e) => e.type === 'error')).toMatchObject({ category: 'modelConfig' });
  });

  it('重新命名、刪除；別的個人檔案看不到也動不了', async () => {
    const { send } = makeQueue();
    const r = await send('要改名的對話');
    await svc.renameThread(r.threadId, 'me', '新名字');
    expect((await svc.listThreads('me')).find((t) => t.id === r.threadId)?.title).toBe('新名字');
    await expect(svc.renameThread(r.threadId, 'me', '  ')).rejects.toThrow('標題不能空白');
    await expect(svc.getThread(r.threadId, 'someone-else')).rejects.toThrow('找不到');
    expect((await svc.listThreads('someone-else')).length).toBe(0);
    await svc.deleteThread(r.threadId, 'me');
    expect((await svc.listThreads('me')).some((t) => t.id === r.threadId)).toBe(false);
  });

  it('測試連線：成功時回傳伺服器上的模型清單', async () => {
    const r = await svc.testProvider(cfg({ model: '' }));
    expect(r).toMatchObject({ ok: true, models: ['fake-model', 'other-model'] });
  });

  it('測試連線：網址少了 /v1 → 失敗並提示', async () => {
    const r = await svc.testProvider(cfg({ url: llm.url.replace(/\/v1$/, '') }));
    expect(r.ok).toBe(false);
    expect(r.message).toContain('/v1');
  });

  it('測試連線：Key 錯誤', async () => {
    const r = await svc.testProvider(cfg({ apiKey: 'nope-123' }));
    expect(r).toMatchObject({ ok: false, category: 'apiKey' });
  });

  it('提供者清單：常用的在最上面，最後是 Ollama 和 OpenAI 相容', () => {
    const c = svc.catalog();
    expect(c.slice(0, 6).map((p) => p.id)).toEqual([
      'openai',
      'anthropic',
      'google',
      'openrouter',
      'ollama',
      'openai-compatible',
    ]);
    expect(c.length).toBeGreaterThan(100);
    const anth = c.find((p) => p.id === 'anthropic')!;
    expect(anth.models.length).toBeGreaterThan(0);
  });

  it('第二輪一送出就停止：前一則完整的回答不會被標成已停止', async () => {
    const { send } = makeQueue();
    const a = await send('第一輪');
    await send('請慢慢回答', { threadId: a.threadId }, 1);
    const msgs = await svc.getThread(a.threadId, 'me');
    expect(msgs[1]).toMatchObject({ role: 'assistant', text: FAKE_REPLY });
    expect(msgs[1]?.stopped).toBeUndefined();
  });

  it('提供者回應裡帶著 Key（像真的 401）：事件、資料庫檔案裡都找不到 Key', async () => {
    const { send } = makeQueue();
    const wrong = 'leaky-key-8842';
    const r = await send('你好', { llm: cfg({ apiKey: wrong }) });
    expect(JSON.stringify(r.ev)).not.toContain(wrong);
    expect(JSON.stringify(await svc.getThread(r.threadId, 'me'))).not.toContain(wrong);
    for (const f of fs.readdirSync(dir)) expect(fs.readFileSync(path.join(dir, f)).includes(wrong), f).toBe(false);
  });

  it('自訂網址的額外 HTTP 標頭真的有送到伺服器', async () => {
    const { send } = makeQueue();
    await send('你好', { llm: cfg({ headers: { 'X-Team': 'team-42' } }) });
    expect(llm.requests.filter((x) => x.body.stream).at(-1)?.headers['x-team']).toBe('team-42');
  });

  it('第一輪就出錯（沒有標題）：清單暫用第一則提問', async () => {
    const { send } = makeQueue();
    const r = await send('這是第一則提問', { llm: cfg({ model: 'err-500' }) });
    expect((await svc.listThreads('me')).find((t) => t.id === r.threadId)?.title).toBe('這是第一則提問');
  }, 30_000);
}, 60_000);

describe('測試連線用哪個模型', () => {
  const base: LlmConfig = { kind: 'anthropic', providerName: 'A', model: '', vision: false, reasoning: false };
  it('已選模型就用選的', () => expect(pickTestModel({ ...base, model: 'm1' })).toBe('m1'));
  it('常用提供者還沒選模型：用便宜的模型（設定精靈先測試、後選模型）', () => {
    expect(pickTestModel(base)).toBe('claude-haiku-4-5');
    expect(pickTestModel({ ...base, kind: 'openai' })).toBe('gpt-4.1-mini');
  });
  it('其他內建提供者：清單上第一個', () => expect(pickTestModel({ ...base, kind: 'groq' })).not.toBe(''));
  it('自訂網址：伺服器上的第一個；查不到就空白', () => {
    expect(pickTestModel({ ...base, kind: 'openai-compatible' }, ['x', 'y'])).toBe('x');
    expect(pickTestModel({ ...base, kind: 'openai-compatible' })).toBe('');
  });
});

describe('側欄的回答開頭', () => {
  it('拿掉 Markdown 符號', () => {
    expect(
      plainText(
        '11 月共有 **6 份報價單**。\n\n#### 前 3 名\n\n| 客戶 | 金額 |\n|---|---|\n| A | 1 |\n\n- 第一點：`SUMIF`\n\n```excel\n=SUM(A)\n```',
      ),
    ).toBe('11 月共有 6 份報價單。 前 3 名 客戶 金額 A 1 第一點：SUMIF');
  });
});
