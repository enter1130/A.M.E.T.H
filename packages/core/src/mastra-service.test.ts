// MastraService 的整合測試：真的 Mastra＋LibSQL，LLM 是本機的假伺服器（不連外部）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MEMORY_TOO_LONG, type AgentChatSendArgs, type LlmConfig } from '@projecta/shared';
import { FAKE_REPLY, FAKE_TITLE, startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { PROVIDER_REGISTRY } from '@mastra/core/llm';
import { createTool } from '@mastra/core/tools';
import { z } from 'zod';
import { codeModeInstructions } from '@projecta/tools';
import { blankPdf, makePdf } from '@projecta/shared/node';
import { chatArgs, chatQueue, fakeLlmConfig, label, until } from './testing/kit.js';
import type { McpManager } from './mcp.js';
import { buildUserInput, splitAttachments } from './attachments.js';
import {
  HISTORY_MAX_TOKENS,
  historyBudget,
  MastraService,
  organizeAt,
  OUTPUT_MAX_TOKENS,
  TOOL_SEARCH_THRESHOLD,
} from './mastra-service.js';
import { catalog, pickTestModel, testProvider } from './providers.js';
import { plainText } from '@projecta/shared';

const KEY = 'corp-key-ZX81';
let llm: FakeLlm;
let svc: MastraService;
let dir: string;

beforeAll(async () => {
  // other-model 回報的長度比可填的下限小，不收
  llm = await startFakeLlm({
    key: KEY,
    models: ['fake-model', 'other-model'],
    contextLen: { 'fake-model': 131072, 'other-model': 512 },
  });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svc-'));
  svc = new MastraService({ dataDir: dir, debugTools: true });
});
afterAll(async () => {
  await llm.close();
});

const cfg = (over: Partial<LlmConfig> = {}) => fakeLlmConfig(llm.url, KEY, over);
const makeQueue = () => chatQueue(svc, () => chatArgs(cfg(), dir, { nickname: '小明' }));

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
    expect(sys).toContain('小明');
    // 現在時間：這次的提問前面另一則（不在最前面的指示裡，spikes/23）
    const users = (req.body.messages as { role: string }[]).filter((m) => m.role === 'user');
    expect(JSON.stringify(users.at(-2))).toContain('現在時間：');
  });

  it('同一個對話接著問：LLM 看得到前面的內容', async () => {
    const { send } = makeQueue();
    const a = await send('第一句');
    await send('第二句', { threadId: a.threadId });
    const req = llm.requests.filter((x) => x.body.stream).at(-1)!;
    expect(JSON.stringify(req.body.messages)).toContain('第一句');
    expect((await svc.getThread(a.threadId, 'me')).length).toBe(4);
  });

  it('上下文長度（設定填的，整理長對話關掉時）：Mastra 照這次的預算從最舊的不帶；沒填用 80,000', async () => {
    // 整理長對話打開時，還沒整理的訊息 Mastra 全部帶上（觀察記憶自己管長度，技術驗證 52），預算只在關掉時有用
    const { send } = makeQueue();
    const off = { organizeOff: true };
    const a = await send('舊內容標記ZQ ' + '很長的舊內容。'.repeat(4_000), off);
    const lastBody = () => JSON.stringify(llm.requests.filter((x) => x.body.stream).at(-1)!.body.messages);
    // 預算 32,768 − 16,384：第一則（約 2.8 萬字）放不下，不帶
    await send('第二句', { threadId: a.threadId, llm: cfg({ contextTokens: 32_768 }), ...off });
    expect(lastBody()).not.toContain('舊內容標記ZQ');
    // 沒填：80,000，放得下
    await send('第三句', { threadId: a.threadId, ...off });
    expect(lastBody()).toContain('舊內容標記ZQ');
  });

  it('停止：部分回答保留，標記已停止', async () => {
    const { send } = makeQueue();
    const r = await send('請慢慢回答', {}, (e) => e.type === 'text');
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

  it.each([
    ['NOANSWER', 'noAnswer'],
    ['ABORTEND', 'incomplete'],
  ])('只有思考就結束（%s，技術驗證 51）：狀態完成、結束原因 %s，不報錯；重開對話還在', async (q, reason) => {
    const { send } = makeQueue();
    const r = await send(q, { llm: cfg({ reasoning: true }) });
    expect(r.ev.at(-1)).toMatchObject({ type: 'finish', reason });
    expect(r.ev.filter((e) => e.type === 'error' || e.type === 'toolResult')).toEqual([]);
    const last = (await svc.getThread(r.threadId, 'me')).at(-1);
    expect(last).toMatchObject({ role: 'assistant', text: '', timing: { reason } });
    expect(last?.error).toBeUndefined();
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

  it('每段思考的秒數（UI-21）：重開對話時思考的段數跟記下的秒數一樣多；Mastra 整步拿掉的記憶那一步不算；改版前只記一個數字的給第一段', async () => {
    const { send } = makeQueue();
    const memory = { name: 'updateWorkingMemory', args: { memory: '- 住台北' } };
    const ping = { name: 'ping', args: {} };
    // 思考 → 只有記憶（Mastra 整步拿掉）→ 思考 → 記憶＋工具（留著）→ 思考 → 工具 → 思考 → 回答
    const r = await send(`THINK TOOLCALLS ${JSON.stringify([memory, { parallel: [memory, ping] }, ping])}`, {
      resourceId: 'think',
    } as Partial<AgentChatSendArgs>);
    const last = (await svc.getThread(r.threadId, 'think')).at(-1)!;
    const thinks = (last.parts ?? []).filter((p) => p.type === 'reasoning');
    expect(thinks.map((p) => p.type === 'reasoning' && p.text)).toEqual(['第 2 段思考', '第 3 段思考', '第 4 段思考']);
    expect(last.timing?.thinkSecs).toHaveLength(3);
    // 改版前的紀錄：timing 只有 thinkSec
    const old = 'thread-old-timing';
    await svc.memory.createThread({ threadId: old, resourceId: 'think', title: '舊的' });
    await svc.memory.saveMessages({
      messages: [
        {
          id: 'o1',
          role: 'user',
          threadId: old,
          resourceId: 'think',
          createdAt: new Date(1),
          content: { format: 2, parts: [{ type: 'text', text: '問' }] },
        },
        {
          id: 'o2',
          role: 'assistant',
          threadId: old,
          resourceId: 'think',
          createdAt: new Date(2),
          content: { format: 2, parts: [{ type: 'text', text: '答' }], metadata: { timing: { thinkSec: 5 } } },
        },
      ] as never,
    });
    expect((await svc.getThread(old, 'think')).at(-1)?.timing).toEqual({ thinkSecs: [5] });
  });

  it('中途斷掉的回答（技術驗證 49、10 §6.3）：App 重開後放回原本的位置，帶提問、Skill、任務卡；再問新的也還在；刪除對話時拿掉', async () => {
    const { send } = makeQueue();
    const r = await send('先問一題');
    // 模擬：另一個回答開始後 App 被關掉，留下這個回答的紀錄；同一個資料夾開第二個（像 App 重開），讀到這個紀錄
    const at = new Date().toISOString();
    const asked = {
      skill: { id: 'skill-1', name: '週報' },
      taskCard: { id: 'task-1', name: '新聞', prompt: '附上連結' },
    };
    fs.writeFileSync(
      path.join(dir, 'running-answers.json'),
      JSON.stringify([{ runId: 'run-cut', threadId: r.threadId, resourceId: 'me', text: '被打斷的提問', asked, at }]),
    );
    const svc2 = new MastraService({ dataDir: dir });
    const again = chatQueue(svc2, () => chatArgs(cfg(), dir));
    await again.send('接著問別的', { threadId: r.threadId });
    const msgs = await svc2.getThread(r.threadId, 'me');
    expect(msgs.map((m) => (m.unsaved ? `沒存：${m.unsaved.text}` : `${m.role}：${m.text}`))).toEqual([
      'user：先問一題',
      `assistant：${FAKE_REPLY}`,
      '沒存：被打斷的提問',
      'user：接著問別的',
      `assistant：${FAKE_REPLY}`,
    ]);
    expect(msgs[2]).toMatchObject({ role: 'assistant', runId: 'run-cut', unsaved: { asked } });
    expect(msgs[2]).not.toHaveProperty('stopped');
    expect(msgs[2]).not.toHaveProperty('error');
    // 刪除對話時一起拿掉
    await svc2.deleteThread(r.threadId, 'me');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'running-answers.json'), 'utf8'))).toEqual([]);
  });

  it('出錯：Mastra 存了這則回答和錯誤就不另外記；按停止時什麼都還沒有：留著提問、標已停止（10 §6.3）', async () => {
    const { send } = makeQueue();
    const bad = await send('金鑰錯的提問', { llm: cfg({ apiKey: 'wrong-key' }) });
    const failed = await svc.getThread(bad.threadId, 'me');
    expect(failed.at(-1)).toMatchObject({ role: 'assistant', runId: bad.runId, error: { category: 'apiKey' } });
    expect(failed.some((m) => m.unsaved)).toBe(false);
    const stopped = await send('一送出就停止', {}, (e) => e.type === 'start');
    const last = (await svc.getThread(stopped.threadId, 'me')).at(-1)!;
    expect(last).toMatchObject({ runId: stopped.runId, unsaved: { text: '一送出就停止' }, stopped: true });
    expect(last).not.toHaveProperty('error');
  });

  it('送出前檢查對話：別的個人檔案的對話送不進去；還沒建的新對話、自己的對話可以', async () => {
    const { send } = makeQueue();
    const r = await send('我的對話');
    await expect(svc.checkSendTo(r.threadId, 'other')).rejects.toThrow('找不到這個對話');
    await expect(svc.checkSendTo(r.threadId, 'me')).resolves.toBeUndefined();
    await expect(svc.checkSendTo('thread-還沒建', 'other')).resolves.toBeUndefined();
  });

  it('排隊中的回答：排進去就記下來（App 關掉時還在）；排隊中取消就拿掉', async () => {
    const { q, finished } = makeQueue();
    const first = q.send(chatArgs(cfg(), dir, { text: '請慢慢回答' }));
    const queued = q.send(chatArgs(cfg(), dir, { text: '排隊的提問', threadId: first.threadId }));
    const cancelled = q.send(chatArgs(cfg(), dir, { text: '取消的提問', threadId: first.threadId }));
    expect(queued.queued && cancelled.queued).toBe(true);
    q.stop(cancelled.runId);
    await until(async () => (await svc.listThreads('me')).some((t) => t.id === first.threadId), '對話建好');
    // App 在這時被關掉：同一個資料夾開第二個
    const msgs = await new MastraService({ dataDir: dir }).getThread(first.threadId, 'me');
    expect(msgs.flatMap((m) => (m.unsaved ? [m.unsaved.text] : []))).toEqual(['請慢慢回答', '排隊的提問']);
    q.stop(first.runId);
    q.stop(queued.runId);
    await finished(queued.runId);
  });

  it('新對話的第一步還沒做完（2026-12-15）：清單已經有這則對話，沒有標題時顯示第一則提問的文字', async () => {
    const { send } = makeQueue();
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let holding = false;
    const oldBridge = svc.bridge;
    svc.bridge = {
      request: async () => {
        holding = true;
        await hold;
        return [];
      },
    } as never;
    try {
      const text = `TOOLCALLS ${JSON.stringify([{ name: 'listTasks', args: {} }])}`;
      const done = send(text, { resourceId: 'first' });
      await until(() => holding, '工具卡住');
      const list = await svc.listThreads('first');
      expect(list).toHaveLength(1);
      expect(list[0]!.title).toBe(text.slice(0, 40));
      release();
      await done;
    } finally {
      release();
      svc.bridge = oldBridge;
    }
  });

  it('還沒做完的那一步（2026-12-15）：已經顯示的思考、工具記進「正在回答」，App 重開後接在「被打斷」那一則；做完就清掉', async () => {
    const { send } = makeQueue();
    let release!: () => void;
    const hold = new Promise<void>((r) => (release = r));
    let holding = false;
    const oldBridge = svc.bridge;
    svc.bridge = {
      request: async () => {
        holding = true;
        await hold;
        return [];
      },
    } as never;
    const file = path.join(dir, 'running-answers.json');
    try {
      // 思考 → 呼叫工具（卡在工具裡：這一步還沒做完，Mastra 還沒存）
      const done = send(`THINK TOOLCALLS ${JSON.stringify([{ name: 'listTasks', args: {} }])}`, {
        resourceId: 'cut',
      });
      await until(() => holding, '工具卡住');
      // 最多每秒寫一次檔：等到檔案裡有這一步
      await until(() => fs.readFileSync(file, 'utf8').includes('"step"'), '還沒做完的那一步寫進檔案');
      const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { threadId: string; resourceId: string }[];
      const threadId = saved.find((x) => x.resourceId === 'cut')!.threadId;
      // 同一個資料夾開第二個（像 App 重開）
      const svc2 = new MastraService({ dataDir: dir });
      const last = (await svc2.getThread(threadId, 'cut')).at(-1)!;
      expect(last.unsaved).toBeTruthy();
      expect(last.parts?.map((p) => p.type)).toEqual(['reasoning', 'tool']);
      const tool = last.parts![1]!;
      expect(tool).toMatchObject({ type: 'tool', toolName: 'listTasks' });
      expect(last.timing?.thinkSecs).toHaveLength(1);
      expect(last.timing?.steps?.[tool.type === 'tool' ? tool.toolCallId : '']).toMatchObject({ stopped: true });
      release();
      await done;
      // 回答結束（紀錄裡有這個回答）：拿掉
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).not.toContainEqual(expect.objectContaining({ threadId }));
    } finally {
      release();
      svc.bridge = oldBridge;
    }
  });

  it('測試連線：成功時回傳伺服器上的模型清單和回報的上下文長度', async () => {
    const r = await testProvider(cfg({ model: '' }));
    expect(r).toMatchObject({ ok: true, models: ['fake-model', 'other-model'] });
    expect(r.modelContext).toEqual({ 'fake-model': 131072 });
  });

  it('測試連線：還沒選模型、伺服器沒有模型清單 → 連得上，選模型時自己輸入（08F-1）；Key 錯、連不上照樣失敗', async () => {
    const r = await testProvider(cfg({ model: '', url: llm.url.replace(/\/v1$/, '/nolist') }));
    expect(r).toMatchObject({ ok: true, noModelList: true });
    expect(await testProvider(cfg({ model: '', apiKey: 'nope-123' }))).toMatchObject({ ok: false, category: 'apiKey' });
    expect(await testProvider(cfg({ model: '', url: 'http://127.0.0.1:9/v1' }))).toMatchObject({ ok: false });
  });

  it('測試連線：網址少了 /v1 → 失敗並提示', async () => {
    const r = await testProvider(cfg({ url: llm.url.replace(/\/v1$/, '') }));
    expect(r.ok).toBe(false);
    expect(r.message).toContain('/v1');
  });

  it('測試連線：Key 錯誤', async () => {
    const r = await testProvider(cfg({ apiKey: 'nope-123' }));
    expect(r).toMatchObject({ ok: false, category: 'apiKey' });
  });

  it('提供者清單：常用的在最上面，最後是 Ollama 和 OpenAI 相容', () => {
    const c = catalog();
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
    // 已停用的模型照 Mastra 模型資料的 deprecatedModels 標出來，其他的不標
    const reg = (PROVIDER_REGISTRY as unknown as Record<string, { deprecatedModels?: string[] }>).openai!;
    const openai = c.find((p) => p.id === 'openai')!;
    expect(openai.models.filter((m) => m.deprecated).map((m) => m.id)).toEqual(
      openai.models.map((m) => m.id).filter((m) => reg.deprecatedModels?.includes(m)),
    );
    expect(openai.models.some((m) => m.deprecated)).toBe(true);
  });

  it('對話紀錄的預算：沒填上下文長度用 80,000；有填就減掉一次回答的輸出上限', () => {
    expect(historyBudget({})).toBe(HISTORY_MAX_TOKENS);
    expect(historyBudget({ contextTokens: 131_072 })).toBe(131_072 - OUTPUT_MAX_TOKENS);
  });

  it('整理長對話的門檻：上下文長度的 0.4；沒填用 80,000 的 0.4', () => {
    expect(organizeAt({})).toBe(32_000);
    expect(organizeAt({ contextTokens: 128_000 })).toBe(51_200);
  });

  it('第二輪一送出就停止：前一則完整的回答不會被標成已停止', async () => {
    const { send } = makeQueue();
    const a = await send('第一輪');
    await send('請慢慢回答', { threadId: a.threadId }, (e) => e.type === 'start');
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

  it('每次請求都帶輸出上限；不帶重複懲罰（2026-12-09 拿掉，技術驗證 54）', async () => {
    const { send } = makeQueue();
    await send('你好');
    const body = llm.requests.filter((x) => x.body.stream).at(-1)?.body as Record<string, unknown>;
    expect(body.max_tokens).toBe(16_384);
    expect(body.frequency_penalty).toBeUndefined();
  });

  it('第一輪就出錯（沒有標題）：清單暫用第一則提問', async () => {
    const { send } = makeQueue();
    const r = await send('這是第一則提問', { llm: cfg({ model: 'err-500' }) });
    expect((await svc.listThreads('me')).find((t) => t.id === r.threadId)?.title).toBe('這是第一則提問');
  });

  it('模型產生的標題太長（把回答當標題）：改用第一則提問；自己改的名稱再長也照用（2026-11-30）', async () => {
    const { send } = makeQueue();
    const r = await send('幫我整理報價單');
    const mem = (
      svc as unknown as {
        memory: {
          getThreadById(a: object): Promise<{ metadata?: object } | null>;
          updateThread(a: object): Promise<unknown>;
        };
      }
    ).memory;
    const meta = (await mem.getThreadById({ threadId: r.threadId }))?.metadata ?? {};
    const long = '我會透過 Wiki 進行精準檢索。您可以嘗試以下指令：直接問問題、搜尋特定主題';
    await mem.updateThread({ id: r.threadId, title: long, metadata: meta });
    const title = async () => (await svc.listThreads('me')).find((t) => t.id === r.threadId)?.title;
    expect(await title()).toBe('幫我整理報價單');
    await svc.renameThread(r.threadId, 'me', long);
    expect(await title()).toBe(long);
  });
});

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

describe('附件一律放進 /附件，也放進這則訊息（07 §4.6、§4.9，技術驗證 33、34、37）', () => {
  const PNG_1PX = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );
  const tid = () => `thread-${crypto.randomUUID()}`;
  /** 放在 App 資料夾的 attachments/<對話ID>/，跟 Main 複製的位置一樣 */
  const attIn = (threadId: string, name: string, content: string | Buffer, kind: 'image' | 'pdf' | 'text' = 'text') => {
    const d = path.join(dir, 'attachments', threadId);
    fs.mkdirSync(d, { recursive: true });
    const file = `1-0-${name}`;
    fs.writeFileSync(path.join(d, file), content);
    return { path: path.join(d, file), name, kind, file };
  };
  const readable = (threadId: string, name: string) => path.join(dir, 'attachments', threadId, 'fulltext', name);
  /** 4 萬多字：答案在最後面 */
  const BIG =
    Array.from({ length: 800 }, (_, i) => `第 ${i + 1} 條：一般規定的內容，照公司規章辦理。`.padEnd(50, '。')).join(
      '\n',
    ) + '\n加班餐費每人 185 元（NEEDLE-185）\n';
  const streams = () => llm.requests.filter((x) => x.body.stream);
  const toolsOf = (req: FakeLlm['requests'][number]) =>
    ((req.body.tools as { function: { name: string } }[] | undefined) ?? []).map((t) => t.function.name);
  const systemOf = (req: FakeLlm['requests'][number]) =>
    JSON.stringify((req.body.messages as { role: string }[]).filter((m) => m.role === 'system'));
  const toolText = (req: FakeLlm['requests'][number]) =>
    JSON.stringify((req.body.messages as { role: string }[]).filter((m) => m.role === 'tool'));

  it('文字附件：內容放進這則訊息（沒超過讀檔一次的量就是全文），全文也在 /附件；紀錄裡拆回附件和原本的話', async () => {
    const threadId = tid();
    const files = [attIn(threadId, '筆記.txt', '專案代號是 ORCA-77')];
    const r = await makeQueue().send('代號是什麼？', { threadId, attachments: files } as Partial<AgentChatSendArgs>);
    const first = streams().at(-1)!;
    expect(JSON.stringify(first.body.messages)).toContain(
      '<附件 name=\\"筆記.txt\\" file=\\"1-0-筆記.txt\\" kind=\\"text\\" 說明=\\"全文在 /附件/1-0-筆記.txt（13 字）\\">\\n專案代號是 ORCA-77\\n</附件>',
    );
    expect(systemOf(first)).toContain('- /附件: local (read-only)');
    expect(fs.readFileSync(readable(threadId, '1-0-筆記.txt'), 'utf8')).toBe('專案代號是 ORCA-77');
    const msgs = await svc.getThread(r.threadId, 'me');
    expect(msgs[0]).toMatchObject({
      role: 'user',
      text: '代號是什麼？',
      attachments: [{ name: '筆記.txt', kind: 'text' }],
    });
  });

  it('圖片：放進這則訊息（image_url），原檔也在 /附件；紀錄裡有縮圖網址', async () => {
    const threadId = tid();
    const files = [attIn(threadId, '截圖.png', PNG_1PX, 'image')];
    const r = await makeQueue().send('圖片有什麼？', {
      threadId,
      attachments: files,
      llm: cfg({ vision: true }),
    } as Partial<AgentChatSendArgs>);
    const sent = JSON.stringify(streams().at(-1)!.body.messages);
    expect(sent).toContain('說明=\\"原檔在 /附件/1-0-截圖.png\\"/>');
    expect(sent).toContain('data:image/png;base64,');
    expect(fs.readFileSync(readable(threadId, '1-0-截圖.png'))).toEqual(PNG_1PX);
    const [u] = await svc.getThread(r.threadId, 'me');
    expect(u).toMatchObject({
      text: '圖片有什麼？',
      attachments: [{ name: '截圖.png', kind: 'image', file: '1-0-截圖.png' }],
    });
    expect(u!.attachments![0]!.url).toBe(`app-attachment://${r.threadId}/${encodeURIComponent('1-0-截圖.png')}`);
  });

  it('讀不到的附件：標記寫原因，不放進 /附件，回答照常進行、照常存；重開對話附件小卡還在', async () => {
    const threadId = tid();
    const files = [attIn(threadId, '筆記2.txt', '代號 KITE-9'), attIn(threadId, '壞.pdf', 'not a pdf', 'pdf')];
    const r = await makeQueue().send('比較這兩份', { threadId, attachments: files } as Partial<AgentChatSendArgs>);
    const sent = JSON.stringify(streams().at(-1)!.body.messages);
    expect(sent).toContain('kind=\\"pdf\\" 說明=\\"無法讀取：檔案損壞、有密碼或格式不正確\\"/>');
    expect(fs.existsSync(readable(threadId, '1-0-壞.pdf.txt'))).toBe(false);
    expect(fs.existsSync(readable(threadId, '1-0-壞.pdf'))).toBe(false);
    expect(fs.existsSync(readable(threadId, '1-0-筆記2.txt'))).toBe(true);
    expect(r.ev.filter((e) => e.type === 'error' || e.type === 'toolResult')).toEqual([]);
    const msgs = await svc.getThread(r.threadId, 'me');
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(msgs[0]).toMatchObject({
      text: '比較這兩份',
      attachments: [
        { name: '筆記2.txt', kind: 'text' },
        { name: '壞.pdf', kind: 'pdf' },
      ],
    });
  });

  it('掃描版 PDF（沒有文字）：每頁畫成圖片放進 /附件，訊息附前 5 頁和說明；開啟對話照樣是 PDF 小卡（技術驗證 39）', async () => {
    const threadId = tid();
    const files = [attIn(threadId, '掃描.pdf', blankPdf(6), 'pdf')];
    const r = await makeQueue().send('內容是什麼？', {
      threadId,
      attachments: files,
      llm: cfg({ vision: true }),
    } as Partial<AgentChatSendArgs>);
    const sent = JSON.stringify(streams().at(-1)!.body.messages);
    expect(sent).toContain(
      '說明=\\"掃描檔，沒有文字，每頁轉成圖片：/附件/1-0-掃描.pdf-第1頁.png～第6頁.png（共 6 頁），這裡只附前 5 頁，其餘的用讀檔的工具看\\"/>',
    );
    expect(sent.split('data:image/png;base64,').length - 1).toBe(5);
    for (let p = 1; p <= 6; p++) expect(fs.existsSync(readable(threadId, `1-0-掃描.pdf-第${p}頁.png`))).toBe(true);
    // 原始檔也在 /附件（讀文件讀得到後面的頁）
    expect(fs.existsSync(readable(threadId, '1-0-掃描.pdf'))).toBe(true);
    const [u] = await svc.getThread(r.threadId, 'me');
    expect(u).toMatchObject({ text: '內容是什麼？', attachments: [{ name: '掃描.pdf', kind: 'pdf' }] });
  });

  it('PDF、圖片的原始檔也放進 /附件（硬連結，不多佔磁碟），PDF 另外有讀出來的文字；文字類只有一份（2026-12-10）', async () => {
    const threadId = tid();
    const pdf = attIn(threadId, '報價.pdf', makePdf(['TOTAL 128400']), 'pdf');
    const png = { ...attIn(threadId, '圖.png', PNG_1PX, 'image'), file: '1-1-圖.png' };
    fs.renameSync(png.path, path.join(path.dirname(png.path), png.file));
    png.path = path.join(path.dirname(png.path), png.file);
    const txt = { ...attIn(threadId, '筆記.txt', '代號 ORCA'), file: '1-2-筆記.txt' };
    fs.renameSync(txt.path, path.join(path.dirname(txt.path), txt.file));
    txt.path = path.join(path.dirname(txt.path), txt.file);
    await buildUserInput('問', [pdf, png, txt]);
    expect(fs.readdirSync(path.dirname(readable(threadId, 'x'))).sort()).toEqual([
      '1-0-報價.pdf',
      '1-0-報價.pdf.txt',
      '1-1-圖.png',
      '1-2-筆記.txt',
    ]);
    expect(fs.readFileSync(readable(threadId, '1-0-報價.pdf.txt'), 'utf8')).toBe('--- 第 1 頁 ---\nTOTAL 128400');
    // 同一個檔案（硬連結）
    for (const a of [pdf, png]) expect(fs.statSync(readable(threadId, a.file)).nlink).toBe(2);
  });

  it('試算表：/附件 裡只有原始檔（用讀表讀，技術驗證 73）；訊息裡照樣附內容，說明指向原始檔', async () => {
    const threadId = tid();
    const md = path.join(dir, `${threadId}.md`);
    fs.writeFileSync(md, '| 品名 | 小計 |\n| --- | --- |\n| 真空幫浦 | 170000 |\n');
    const { convert } = await import('officeparser');
    const xlsx = {
      ...attIn(threadId, '報價.xlsx', Buffer.from((await convert(md, 'xlsx')).value as unknown as Uint8Array)),
      kind: 'office' as const,
    };
    const input = (await buildUserInput('問', [xlsx])) as { content: { type: string; text?: string }[] }[];
    expect(fs.readdirSync(path.dirname(readable(threadId, 'x')))).toEqual(['1-0-報價.xlsx']);
    expect(input[0]!.content[0]!.text).toMatch(
      /^<附件 name="報價\.xlsx" file="1-0-報價\.xlsx" kind="office" 說明="試算表，原檔在 \/附件\/1-0-報價\.xlsx（\d+ 字）">\n[\s\S]*\| 真空幫浦 \| 170000 \|/,
    );
  });

  it('圖片檔案不見了：標記寫原因；沒有附件就只有原本的話；Skill、任務卡記在 metadata', async () => {
    const input = await buildUserInput('問', [
      { path: path.join(dir, '沒有.png'), name: '沒有.png', kind: 'image', file: '沒有.png' },
    ]);
    expect(input).toEqual([
      {
        role: 'user',
        content: [
          { type: 'text', text: '<附件 name="沒有.png" file="沒有.png" kind="image" 說明="無法讀取：檔案不見了"/>\n' },
          { type: 'text', text: '問' },
        ],
      },
    ]);
    expect(await buildUserInput('問')).toEqual([{ role: 'user', content: [{ type: 'text', text: '問' }] }]);
    const asked = { taskCard: { id: 'task-1', name: '新聞', prompt: '附上連結' } };
    expect(await buildUserInput('問', [], { runId: 'run-1', asked })).toEqual([
      { role: 'user', content: [{ type: 'text', text: '問' }], metadata: { runId: 'run-1', asked } },
    ]);
  });

  it('附在訊息裡的內容：開啟對話照樣拆回附件小卡；內容裡的結尾標記不會打斷', () => {
    const old =
      '<附件 name="怪.txt" file="1-0-怪.txt" kind="text" 說明="全文在 /附件/1-0-怪.txt（9 字）">\na<\\/附件>b\n</附件>\n' +
      '<附件 name="圖.png" file="1-1-圖.png" kind="image"/>\n' +
      '<附件 name="報價.xlsx" file="1-2-報價.xlsx" kind="office" 說明="試算表，原檔在 /附件/1-2-報價.xlsx（7 字）">\n| 品名 |\n</附件>\n問';
    expect(splitAttachments('t', old)).toEqual({
      text: '問',
      attachments: [
        { name: '怪.txt', kind: 'text', file: '1-0-怪.txt' },
        { name: '圖.png', kind: 'image', file: '1-1-圖.png', url: 'app-attachment://t/1-1-%E5%9C%96.png' },
        { name: '報價.xlsx', kind: 'office', file: '1-2-報價.xlsx' },
      ],
    });
  });

  it('沒有附件的對話不掛 /附件；大文件訊息裡只附前面一段，後面的用原生的搜尋、讀檔讀得到；追問時還掛著', async () => {
    const { send } = makeQueue();
    await send('先聊一句');
    const plain = streams().at(-1)!;
    // 沒有授權資料夾也沒有附件：一樣有檔案工具，掛著助理的資料夾（UI-34），說明是 Mastra 原生的掛載清單
    expect(toolsOf(plain)).toEqual(expect.arrayContaining(['mastra_workspace_write_file', 'moveFiles']));
    expect(systemOf(plain)).toContain('- /助理的資料夾: 助理自己的資料夾，沒說存哪裡時存這裡');
    // 掛載清單沒有 /附件（計算說明的例子裡有 /附件，是固定的文字，技術驗證 83）
    expect(systemOf(plain)).not.toContain('- /附件:');

    const threadId = tid();
    const files = [attIn(threadId, '規章.txt', BIG)];
    const q =
      'TOOLCALLS [{"name":"mastra_workspace_grep","args":{"pattern":"NEEDLE"}},' +
      '{"name":"mastra_workspace_read_file","args":{"path":"/附件/1-0-規章.txt","offset":801,"limit":1}}]';
    const r = await send(q, { threadId, attachments: files } as Partial<AgentChatSendArgs>);
    const reqs = streams().filter((x) => JSON.stringify(x.body.messages).includes('NEEDLE'));
    const first = reqs[0]!;
    expect(toolsOf(first)).toEqual(
      expect.arrayContaining(['mastra_workspace_read_file', 'mastra_workspace_grep', 'readDocument']),
    );
    // 刪除用 App 的（進回收筒），Mastra 的 delete 關掉
    expect(toolsOf(first)).not.toContain('mastra_workspace_delete');
    // 訊息裡：前面一段（讀檔工具一次的量）＋說後面怎麼讀；最後那行不在
    const user = JSON.stringify((first.body.messages as { role: string }[]).filter((m) => m.role === 'user').at(-1));
    expect(user).toContain('第 1 條');
    expect(user).toContain('這裡只附前面一段，後面的用讀檔、搜尋的工具讀');
    expect(user).not.toContain('NEEDLE-185');
    expect(systemOf(first)).toContain('- /附件: local (read-only)');
    // grep 找到、read_file 讀到最後那行（工具結果在下一次請求裡）
    expect(reqs.map(toolText).join('')).toContain('NEEDLE-185');
    expect(r.ev.some((e) => e.type === 'finish')).toBe(true);

    // 追問（沒有新附件）：同一段對話還是掛著 /附件
    await send('再問一次', { threadId });
    expect(systemOf(streams().at(-1)!)).toContain('- /附件: local (read-only)');
  });

  it('只能讀這段對話的附件：別段對話的讀不到；/附件 寫不進去', async () => {
    const other = tid();
    await buildUserInput('', [attIn(other, '別人.txt', BIG)]);
    const threadId = tid();
    const files = [attIn(threadId, '規章.txt', BIG)];
    const q = `TOOLCALLS ${JSON.stringify([
      { name: 'mastra_workspace_read_file', args: { path: `/附件/../../${other}/fulltext/1-0-別人.txt` } },
      { name: 'mastra_workspace_write_file', args: { path: '/附件/新.txt', content: 'x' } },
    ])}`;
    const r = await makeQueue().send(q, { threadId, attachments: files } as Partial<AgentChatSendArgs>);
    const last = streams().at(-1)!;
    expect(toolText(last)).not.toContain('NEEDLE-185');
    // 跑出掛載樹的路徑：錯誤說可以存檔的資料夾在哪（技術驗證 88；這裡沒有授權資料夾，只有助理的資料夾）
    expect(toolText(last)).toContain('不在任何資料夾裡。可以存檔的資料夾：/助理的資料夾');
    // 寫進唯讀的 /附件：一定失敗，不跳確認卡，直接失敗
    expect(r.ev.some((e) => e.type === 'approvalRequired')).toBe(false);
    expect(fs.existsSync(readable(threadId, '新.txt'))).toBe(false);
  });
});

describe('「看圖片」「深度思考」開關要真的有作用（2026-11-26）', () => {
  const lastBody = () => llm.requests.filter((x) => x.body.stream).at(-1)!.body;
  const system = () => JSON.stringify((lastBody().messages as { role: string }[]).filter((m) => m.role === 'system'));

  it('深度思考打開：自訂網址的請求帶 chat_template_kwargs.enable_thinking = true；關掉：不帶', async () => {
    const { send } = makeQueue();
    await send('想一下', { llm: cfg({ reasoning: true }) });
    expect(lastBody().chat_template_kwargs).toEqual({ enable_thinking: true });
    await send('不用想', { llm: cfg({ reasoning: false }) });
    expect(lastBody()).not.toHaveProperty('chat_template_kwargs');
  });

  const lastUser = () =>
    JSON.stringify((lastBody().messages as { role: string }[]).filter((m) => m.role === 'user').at(-1));

  it('指示只有角色、稱呼，加上能力的兩句（看圖片、工具以外做不到）；不放授權資料夾、使用規則；時間不在指示裡（spikes/23）', async () => {
    const { send } = makeQueue();
    const docs = path.join(dir, 'Docs');
    fs.mkdirSync(docs, { recursive: true });
    await send('你能看圖片嗎？', { llm: cfg({ vision: false }), folders: [docs] });
    expect(system()).not.toContain('現在時間：');
    expect(system()).toContain('小明');
    // 助理的資料夾、授權資料夾：Workspace 原生的掛載清單（09 §24），掛載名稱和說明（displayName，技術驗證 95、105）
    expect(system()).toContain('- /助理的資料夾: 助理自己的資料夾，沒說存哪裡時存這裡 (read-write)');
    expect(system()).toContain('- /Docs: 使用者授權的資料夾 (read-write)');
    // App 自己的指示不放（計算說明是 Mastra 產生的固定內容，例子裡提到「授權資料夾」，技術驗證 83；掛載清單那行上面驗過了）；
    // 真實路徑一律不放（技術驗證 95：寫出完整路徑反而更差）
    const own = system()
      .replace(JSON.stringify(codeModeInstructions()).slice(1, -1), '')
      .replace('使用者授權的資料夾', '');
    expect(own).not.toBe(system());
    for (const x of ['授權', JSON.stringify(docs).slice(1, -1), '規則']) expect(own).not.toContain(x);
    // 看圖片：開或關都只有一句，在最上面的指示裡；使用者的訊息不加東西
    expect(system()).toContain('目前的設定不能看圖片');
    // 工具以外的事做不到（技術驗證 98）
    expect(system()).toContain('工具清單以外的事（例如上網、讀網址的內容）做不到');
    expect(lastUser()).not.toContain('看圖片（');
    await send('那現在呢？', { llm: cfg({ vision: true }) });
    expect(system()).toContain('目前的設定可以看圖片。');
    expect(system()).not.toContain('不能看圖片');
    const tools = (lastBody().tools as { function: { name: string } }[]).map((t) => t.function.name);
    expect(tools).toContain('createTask');
  });

  it('現在時間放在舊對話後面、這次的提問前面（user 角色，不存進紀錄）；同一個對話接著問，前面的指示一模一樣（伺服器的前綴快取用得到，spikes/23）', async () => {
    const { send } = makeQueue();
    const a = await send('第一句');
    const sys1 = system();
    await send('第二句', { threadId: a.threadId });
    const msgs = (lastBody().messages as { role: string; content: unknown }[]).map((m) => [
      m.role,
      JSON.stringify(m.content),
    ]);
    // 最前面的指示沒變
    expect(system()).toBe(sys1);
    // 順序：指示 → 第一句 → 回答 → 這次附上的資訊（現在時間）→ 第二句
    const at = (s: string) => msgs.findIndex(([, c]) => c!.includes(s));
    expect(at('第一句')).toBeLessThan(at('現在時間：'));
    expect(at('現在時間：')).toBe(msgs.length - 2);
    expect(msgs[msgs.length - 2]![0]).toBe('user');
    expect(msgs[msgs.length - 1]![1]).toContain('第二句');
    // 上一次附上的時間不會留在對話紀錄裡（只有這一次的一則）
    expect(msgs.filter(([, c]) => c!.includes('現在時間：'))).toHaveLength(1);
    const saved = await svc.getThread(a.threadId, 'me');
    expect(JSON.stringify(saved)).not.toContain('現在時間：');
  });

  it('角色設定（UI-10）：沒改過用預設；改過用改的；跟 App 加的合成同一則 system 訊息（不多一則，gemma 的樣板只把第一則放進系統區）', async () => {
    const { send } = makeQueue();
    const systems = () =>
      (lastBody().messages as { role: string; content: unknown }[])
        .filter((m) => m.role === 'system')
        .map((m) => String(m.content));
    await send('你好');
    const before = systems().length;
    expect(systems()[0]).toMatch(/^你是使用者的個人助理。用繁體中文（台灣用語）回答/);
    await send('你好', { persona: '你是我的寫作教練，先給結論再給理由。' } as Partial<AgentChatSendArgs>);
    // 第一則 system：角色設定在最前面，接著 App 加的稱呼、看圖片
    expect(systems()[0]).toMatch(/^你是我的寫作教練，先給結論再給理由。\n/);
    expect(systems()[0]).toContain('小明');
    expect(systems()[0]).toContain('看圖片');
    expect(system()).not.toContain('你是使用者的個人助理');
    expect(systems()).toHaveLength(before);
  });

  it('助理的名字：有取才說一句；稱呼寫清楚是使用者的（gemma 會拿使用者的稱呼叫自己，2026-12-02）', async () => {
    const { send } = makeQueue();
    await send('你叫什麼名字？');
    expect(system()).not.toContain('你的名字');
    expect(system()).toContain('請稱呼使用者「小明」（這是使用者，不是你）。');
    await send('你叫什麼名字？', { assistantName: '小球' });
    expect(system()).toContain('你的名字是「小球」。');
  });
});

describe('對話紀錄照最新的設定送出（2026-11-26）', () => {
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  );
  const lastMessages = () => JSON.stringify(llm.requests.filter((x) => x.body.stream).at(-1)!.body.messages);

  it('附的圖片在對話紀錄裡，照現在的設定送：關掉看圖片就不送，打開又送；read_file 讀的圖片只附那一輪的', async () => {
    const threadId = `thread-${crypto.randomUUID()}`;
    const d = path.join(dir, 'attachments', threadId);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, '1-0-舊圖.png'), PNG);
    const files = [
      { path: path.join(d, '1-0-舊圖.png'), name: '舊圖.png', kind: 'image' as const, file: '1-0-舊圖.png' },
    ];
    const images = () => lastMessages().split('data:image/').length - 1;
    const { send } = makeQueue();
    await send('圖片有什麼？', {
      threadId,
      attachments: files,
      llm: cfg({ vision: true }),
    } as Partial<AgentChatSendArgs>);
    expect(images()).toBe(1);

    await send('現在你可以看圖片嗎？', { threadId, llm: cfg({ vision: false }) });
    expect(images()).toBe(0);
    expect(lastMessages()).toContain('目前的設定不能看圖片');

    // 打開後：附的圖片又送；這一輪 read_file 讀的也附
    const read = 'TOOLCALLS [{"name":"mastra_workspace_read_file","args":{"path":"/附件/1-0-舊圖.png"}}]';
    await send(read, { threadId, llm: cfg({ vision: true }) });
    expect(images()).toBe(2);
    // 下一輪只是問：上一輪 read_file 讀的不再附（不會被當成新的圖），附的那張還在
    await send('再看一次', { threadId, llm: cfg({ vision: true }) });
    expect(images()).toBe(1);
    expect(lastMessages()).toContain('之前附的 1 張圖片已省略');
  });

  it('讀文件工具讀到掃描檔：頁面圖片跟 read_file 的圖片同一條路附上（Mastra 的 toModelOutput）；畫面不放圖片本身', async () => {
    const threadId = `thread-${crypto.randomUUID()}`;
    const full = path.join(dir, 'attachments', threadId, 'fulltext');
    fs.mkdirSync(full, { recursive: true });
    fs.writeFileSync(path.join(full, '掃描.pdf'), blankPdf(2));
    const { send } = makeQueue();
    const r = await send('TOOLCALLS [{"name":"readDocument","args":{"path":"/附件/掃描.pdf"}}]', {
      threadId,
      llm: cfg({ vision: true }),
    });
    expect(lastMessages().split('data:image/png').length - 1).toBe(2);
    expect(lastMessages()).toContain('這個工具附了 2 張圖片，放在下一則訊息');
    const shown = r.ev.find((e) => e.type === 'toolResult') as { result?: unknown } | undefined;
    expect(shown?.result).toMatchObject({
      images: '2 張圖片',
      content: '掃描檔，沒有文字，第 1～2 頁轉成圖片（共 2 頁）',
    });
  });
});

describe('思考中按停止（2026-11-26，使用者發現思考會消失）', () => {
  it('已經收到的思考存成一則回答，標「已停止」；重開對話看得到', async () => {
    const { send } = makeQueue();
    // 假伺服器的思考分兩段、中間隔 400ms：收到第一段就按停止
    const r = await send('THINK 想一下', { llm: cfg({ reasoning: true }) }, (e) => e.type === 'reasoning');
    expect(r.ev.some((e) => e.type === 'reasoning')).toBe(true);
    const msgs = await svc.getThread(r.threadId, 'me');
    expect(msgs.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(msgs[1]).toMatchObject({ parts: [{ type: 'reasoning', text: '先看一下問題，' }], stopped: true, text: '' });
  });

  it('只有思考和文字的回答：重開對話一樣照順序給 parts（跟有工具的同一種），思考秒數對得上', async () => {
    const { send } = makeQueue();
    const r = await send('THINK 想一下', { llm: cfg({ reasoning: true }) });
    const last = (await svc.getThread(r.threadId, 'me')).at(-1)!;
    expect(last.parts?.map((p) => p.type)).toEqual(['reasoning', 'text']);
    expect(last.timing?.thinkSecs).toHaveLength(1);
    expect(last).not.toHaveProperty('reasoning');
  });
});

describe('側欄的回答開頭拿掉數學寫法（2026-11-26）', () => {
  it('公式拿掉，價格保留', () => {
    expect(plainText(String.raw`請到**設定頁面 $\rightarrow$ 模型 $\rightarrow$ 打開「看圖片」**功能。`)).toBe(
      '請到設定頁面 模型 打開「看圖片」功能。',
    );
    expect(plainText(String.raw`平均值 $$\bar{x} = \frac{1}{n}$$ 就是這樣`)).toBe('平均值 就是這樣');
    expect(plainText('總金額是 **NT$ 128,400**，運費 $60，從 $100 到 $200')).toBe(
      '總金額是 NT$ 128,400，運費 $60，從 $100 到 $200',
    );
  });
});

describe('長期記憶（3b-1，07 §6）', () => {
  const sysOf = () =>
    JSON.stringify(
      (llm.requests.filter((x) => x.body.stream).at(-1)!.body.messages as { role: string }[]).filter(
        (m) => m.role === 'system',
      ),
    );

  it('模型用 updateWorkingMemory 記下來：同一個個人檔案的新對話看得到，別的個人檔案看不到；指示不是 Mastra 的英文規則', async () => {
    const { send } = makeQueue();
    const remember = `TOOLCALLS ${JSON.stringify([{ name: 'updateWorkingMemory', args: { memory: '- 住台北\n- 偏好簡短回答' } }])}`;
    await send(remember, { resourceId: 'mem-a' } as Partial<AgentChatSendArgs>);
    expect(await svc.getMemory('mem-a')).toBe('- 住台北\n- 偏好簡短回答');

    await send('今天天氣如何？', { resourceId: 'mem-a' } as Partial<AgentChatSendArgs>);
    expect(sysOf()).toContain('你記得的事');
    expect(sysOf()).toContain('住台北');
    // 現在時間不要記（技術驗證 100）
    expect(sysOf()).toContain('現在時間每次都會給，不要記；已經記過的不用重複記。');
    expect(sysOf()).not.toContain('WORKING_MEMORY_SYSTEM_INSTRUCTION');
    expect(sysOf()).not.toContain('First Name');

    await send('今天天氣如何？', { resourceId: 'mem-b' } as Partial<AgentChatSendArgs>);
    expect(sysOf()).not.toContain('住台北');
    expect(await svc.getMemory('mem-b')).toBe('');
  });

  it('設定頁：修改、清除；太長不行', async () => {
    await svc.updateMemory('mem-c', '- 手動寫的\n');
    expect(await svc.getMemory('mem-c')).toBe('- 手動寫的');
    await svc.updateMemory('mem-c', '');
    expect(await svc.getMemory('mem-c')).toBe('');
    await expect(svc.updateMemory('mem-c', 'x'.repeat(20_001))).rejects.toThrow('最多');
  });

  it('設定頁存檔時助理剛記了新的事（UI-40）：帶的開始內容跟現在不一樣就不存、回 changed；一樣才存', async () => {
    await svc.updateMemory('mem-d', '- 住台北');
    expect(await svc.updateMemory('mem-d', '- 住台中', '- 住台北')).toBe('saved');
    expect(await svc.getMemory('mem-d')).toBe('- 住台中');
    // 這中間助理記了「對花生過敏」：設定頁拿的還是「- 住台中」
    await svc.updateMemory('mem-d', '- 住台中\n- 對花生過敏');
    expect(await svc.updateMemory('mem-d', '- 住高雄', '- 住台中')).toBe('changed');
    expect(await svc.getMemory('mem-d')).toBe('- 住台中\n- 對花生過敏');
  });

  it('助理寫的記憶也有上限（全面檢查 ⑤）：超過不存，原記憶留著；原因回給助理，回答照常結束', async () => {
    const { send } = makeQueue();
    await svc.updateMemory('mem-e', '- 原本的');
    const tooLong = `TOOLCALLS ${JSON.stringify([{ name: 'updateWorkingMemory', args: { memory: 'x'.repeat(20_001) } }])}`;
    const r = await send(tooLong, { resourceId: 'mem-e' } as Partial<AgentChatSendArgs>);
    expect(await svc.getMemory('mem-e')).toBe('- 原本的');
    // 下一步送給模型的內容裡有原因；不是「發生內部錯誤」
    expect(JSON.stringify(llm.requests.at(-1)!.body.messages)).toContain(MEMORY_TOO_LONG);
    expect(r.ev.filter((e) => e.type === 'toolResult')).toMatchObject([{ isError: true, result: MEMORY_TOO_LONG }]);
    expect(r.ev.some((e) => e.type === 'error')).toBe(false);
    expect(r.ev.at(-1)).toMatchObject({ type: 'finish', reason: 'complete' });
  });
});

describe('「更新記憶」重開對話後還在（bug，2026-11-26）', () => {
  it('Mastra 沒存的記憶工具放回原本的位置；下一輪送給模型的紀錄裡沒有它', async () => {
    const { send } = makeQueue();
    const docs = path.join(dir, 'MemDocs');
    fs.mkdirSync(docs, { recursive: true });
    const calls = [
      { name: 'mastra_workspace_list_files', args: { path: '/MemDocs' } },
      { name: 'updateWorkingMemory', args: { memory: '- 住台北' } },
    ];
    const r = await send(`TOOLCALLS ${JSON.stringify(calls)}`, {
      resourceId: 'hid',
      folders: [docs],
    } as Partial<AgentChatSendArgs>);
    const live = r.ev.filter((e) => e.type === 'toolCall').map((e) => (e.type === 'toolCall' ? e.toolName : ''));
    const [, answer] = await svc.getThread(r.threadId, 'hid');
    const stored = (answer?.parts ?? [])
      .filter((p) => p.type === 'tool')
      .map((p) => (p.type === 'tool' ? p.toolName : ''));
    expect(stored).toEqual(live);
    expect(stored).toEqual(['mastra_workspace_list_files', 'updateWorkingMemory']);
    const step = answer!.parts!.find((p) => p.type === 'tool' && p.toolName === 'updateWorkingMemory');
    expect(step).toMatchObject({ args: { memory: '- 住台北' }, isError: false });

    await send('下一句', { resourceId: 'hid', threadId: r.threadId, folders: [docs] } as Partial<AgentChatSendArgs>);
    const req = JSON.stringify(llm.requests.filter((x) => x.body.stream).at(-1)!.body.messages);
    expect(req).toContain('mastra_workspace_list_files');
    expect(req).not.toContain('"updateWorkingMemory"');
  });
});

describe('工具失敗重開對話後還是失敗（bug，2026-12-08）', () => {
  it('呼叫不存在的工具：當下是失敗，重開對話也是失敗、結果是 Mastra 的錯誤訊息（Mastra 存成 output-error）', async () => {
    const { send } = makeQueue();
    const r = await send(`TOOLCALLS ${JSON.stringify([{ name: 'hr_salary', args: {} }])}`, { resourceId: 'err' });
    const live = r.ev.find((e) => e.type === 'toolResult');
    expect(live).toMatchObject({ isError: true });
    const [, answer] = await svc.getThread(r.threadId, 'err');
    const step = answer?.parts?.find((p) => p.type === 'tool');
    expect(step).toMatchObject({ toolName: 'hr_salary', isError: true });
    expect(String(step?.type === 'tool' ? step.result : '')).toContain('not found');
  });

  it('計算的程式出錯（Mastra 回 success: false、不丟錯）：當下和重開對話都是失敗，模型收到的照原樣（2026-12-16）', async () => {
    const { send } = makeQueue();
    const code = "const fs = require('fs'); return fs.readFileSync('/a.txt', 'utf-8');";
    const r = await send(`TOOLCALLS ${JSON.stringify([{ name: 'execute_typescript', args: { code } }])}`, {
      resourceId: 'calc-err',
    });
    const live = r.ev.find((e) => e.type === 'toolResult');
    expect(live).toMatchObject({ isError: true, result: { success: false, error: { name: 'ReferenceError' } } });
    const [, answer] = await svc.getThread(r.threadId, 'calc-err');
    expect(answer?.parts?.find((p) => p.type === 'tool')).toMatchObject({
      toolName: 'execute_typescript',
      isError: true,
    });
    // 模型收到的是原本的結果（不是錯誤）：最後一次請求裡有 success: false 和錯誤訊息
    const lastReq = llm.requests.filter((x) => x.body.stream).at(-1)!;
    const toolMsg = (lastReq.body.messages as { role: string; content: string }[]).find((m) => m.role === 'tool')!;
    expect(JSON.parse(toolMsg.content)).toMatchObject({
      success: false,
      error: { message: "'require' is not defined" },
    });
  });
});

describe('每次呼叫模型的計時（2026-11-30 查「送出到開始思考很慢」）', () => {
  it('記下第幾次、App 準備多久、第一個內容多久、請求大小；只有數字', async () => {
    const calls: Record<string, unknown>[] = [];
    svc.onModelCall = (t) => void calls.push({ ...t });
    try {
      const { send } = makeQueue();
      await send('計時測試');
    } finally {
      svc.onModelCall = undefined;
    }
    const first = calls[0]!;
    expect(Object.keys(first).sort()).toEqual(
      ['firstChunkMs', 'promptChars', 'sinceStartMs', 'step', 'toolChars', 'tools'].sort(),
    );
    expect(Object.values(first).every((v) => typeof v === 'number' && v >= 0)).toBe(true);
    expect(first).toMatchObject({ step: 1 });
    expect(first.tools as number).toBeGreaterThan(0);
    expect(first.toolChars as number).toBeGreaterThan(first.tools as number);
    expect(first.promptChars as number).toBeGreaterThan(0);
  });
});

describe('MCP 工具很多時用 Mastra 的工具搜尋（09 §14、spikes/15）', () => {
  const ran: string[] = [];
  /** 假的 MCP：n 個工具，其中一個是 fake_echo */
  const fakeMcp = (n: number) =>
    ({
      // 都是不用問的工具（要問的在下面另一組測試）
      ask: () => () => undefined,
      owns: (n: string) => n.startsWith('fake_'),
      outputDir: function (this: { workDir?: string }, pid: string) {
        return this.workDir && path.join(this.workDir, pid);
      },
      toolsFor: () =>
        Object.fromEntries(
          Array.from({ length: n }, (_, i) => {
            const id = i === 0 ? 'fake_echo' : `fake_tool${i}`;
            return [
              id,
              createTool({
                id,
                description: i === 0 ? '回聲：把收到的文字原樣回傳（echo）' : `第 ${i} 個工具`,
                inputSchema: z.object({ text: z.string().optional() }),
                execute: async (input: { text?: string }) => (ran.push(id), { echo: input.text }),
              }),
            ];
          }),
        ),
    }) as unknown as McpManager;
  const toolsSent = () =>
    ((llm.requests.filter((x) => x.body.stream).at(-1)!.body.tools ?? []) as { function: { name: string } }[]).map(
      (t) => t.function.name,
    );

  it(`MCP 工具 ${TOOL_SEARCH_THRESHOLD} 個以內：照舊直接送，沒有搜尋工具；playwright 的 25 個也是（技術驗證 90）`, async () => {
    const old = svc.mcp;
    try {
      for (const n of [5, 25, TOOL_SEARCH_THRESHOLD]) {
        svc.mcp = fakeMcp(n);
        await makeQueue().send('工具少', { mcpServers: ['x'] } as Partial<AgentChatSendArgs>);
        expect(toolsSent()).toContain('fake_echo');
        expect(toolsSent()).not.toContain('search_tools');
      }
    } finally {
      svc.mcp = old;
    }
  });

  it('有 MCP 工具時，指示不加「工具清單以外的事做不到」那句；沒有時才加（技術驗證 102）', async () => {
    const systemSent = () =>
      JSON.stringify(
        (llm.requests.filter((x) => x.body.stream).at(-1)!.body.messages as { role: string }[]).filter(
          (m) => m.role === 'system',
        ),
      );
    const old = svc.mcp;
    try {
      svc.mcp = fakeMcp(1);
      await makeQueue().send('有 MCP', { mcpServers: ['x'] } as Partial<AgentChatSendArgs>);
      expect(toolsSent()).toContain('fake_echo');
      expect(systemSent()).not.toContain('工具清單以外的事');
      // 伺服器開著但這次回答沒有它的工具（沒啟用、沒連上）：照沒有 MCP 的
      svc.mcp = fakeMcp(0);
      await makeQueue().send('沒有 MCP', { mcpServers: ['x'] } as Partial<AgentChatSendArgs>);
      expect(systemSent()).toContain('工具清單以外的事（例如上網、讀網址的內容）做不到');
    } finally {
      svc.mcp = old;
    }
  });

  it('MCP 的工作資料夾：有 MCP 工具時掛成 /MCP輸出（這個個人檔案的那份，UI-36），指示不多加句子；沒有 MCP 工具時不掛（技術驗證 27、29）', async () => {
    const old = svc.mcp;
    const workDir = path.join(dir, 'tmp', 'mcp');
    fs.mkdirSync(path.join(workDir, 'me', 'fake'), { recursive: true });
    const line = 'MCP 工具回傳的相對路徑';
    const sys = () =>
      JSON.stringify(
        (llm.requests.filter((x) => x.body.stream).at(-1)!.body.messages as { role: string }[]).filter(
          (m) => m.role === 'system',
        ),
      );
    try {
      svc.mcp = Object.assign(fakeMcp(1), { workDir });
      await makeQueue().send('截圖', { mcpServers: ['x'] } as Partial<AgentChatSendArgs>);
      expect(sys()).toContain('- /MCP輸出: App 的暫存（只能搬出、不能存檔） (read-write)');
      expect(sys()).not.toContain(line);
      expect(toolsSent()).toContain('moveFiles');
      svc.mcp = Object.assign(fakeMcp(0), { workDir });
      await makeQueue().send('一般問題', { mcpServers: [] } as Partial<AgentChatSendArgs>);
      expect(sys()).not.toContain('/MCP輸出');
    } finally {
      svc.mcp = old;
    }
  });

  it('超過：MCP 工具不直接送、內建的照送；搜尋 → 載入 → 使用；同一個對話之後還是載入的（context）', async () => {
    const old = svc.mcp;
    svc.mcp = fakeMcp(TOOL_SEARCH_THRESHOLD + 5);
    ran.length = 0;
    try {
      const { send } = makeQueue();
      const over = { mcpServers: ['x'] } as Partial<AgentChatSendArgs>;
      const r1 = await send('一般問題', over);
      expect(toolsSent()).toEqual(expect.arrayContaining(['search_tools', 'load_tool', 'createTask']));
      expect(toolsSent().some((n) => n.startsWith('fake_'))).toBe(false);
      // 可用工具清單（injectCatalog）：指示裡有 MCP 工具的名稱和短說明，模型才知道有哪些可以載入
      const system = JSON.stringify(
        (llm.requests.filter((x) => x.body.stream).at(-1)!.body.messages as { role: string }[]).filter(
          (m) => m.role === 'system',
        ),
      );
      expect(system).toContain('fake_echo');
      expect(system).toContain('回聲');
      const script = `TOOLCALLS ${JSON.stringify([
        { name: 'search_tools', args: { query: 'echo 回聲' } },
        { name: 'load_tool', args: { toolName: 'fake_echo' } },
        { name: 'fake_echo', args: { text: '你好' } },
      ])}`;
      const r2 = await send(script, { ...over, threadId: r1.threadId });
      expect(ran).toEqual(['fake_echo']);
      expect(r2.ev.some((e) => e.type === 'toolResult' && JSON.stringify(e.result).includes('你好'))).toBe(true);
      // 同一個對話再問：載入過的 fake_echo 直接送（從對話紀錄判斷）
      await send('再問一次', { ...over, threadId: r1.threadId });
      expect(toolsSent()).toContain('fake_echo');
      expect(toolsSent().filter((n) => n.startsWith('fake_'))).toEqual(['fake_echo']);
    } finally {
      svc.mcp = old;
    }
  });
});

describe('MCP 工具很多時（搜尋 → 載入的工具）：執行前的確認一樣會問', () => {
  it('載入的工具權限是「詢問」：先跳確認卡，允許了才執行；拒絕就不執行', async () => {
    const ran: string[] = [];
    const tools = Object.fromEntries(
      Array.from({ length: TOOL_SEARCH_THRESHOLD + 5 }, (_, i) => {
        const id = i === 0 ? 'fake_echo' : `fake_tool${i}`;
        return [
          id,
          createTool({
            id,
            description: i === 0 ? '回聲：把收到的文字原樣回傳（echo）' : `第 ${i} 個工具`,
            inputSchema: z.object({ text: z.string().optional() }),
            execute: async (input: { text?: string }) => (ran.push(id), { echo: input.text }),
          }),
        ];
      }),
    );
    const old = svc.mcp;
    svc.mcp = {
      toolsFor: () => tools,
      owns: (n: string) => n.startsWith('fake_'),
      outputDir: () => undefined,
      ask: () => (toolName: string) =>
        toolName === 'fake_echo' ? { level: 'confirm', reason: '假的：echo' } : undefined,
    } as unknown as McpManager;
    try {
      const script = `TOOLCALLS ${JSON.stringify([
        { name: 'search_tools', args: { query: 'echo 回聲' } },
        { name: 'load_tool', args: { toolName: 'fake_echo' } },
        { name: 'fake_echo', args: { text: '你好' } },
      ])}`;
      const over = { mcpServers: ['x'] } as Partial<AgentChatSendArgs>;
      for (const decision of ['allow', 'deny'] as const) {
        ran.length = 0;
        const { send, events, respond } = makeQueue();
        let ranWhenAsked: string[] | undefined;
        const t = setInterval(() => {
          const a = events.find((e) => e.type === 'approvalRequired');
          if (a?.type !== 'approvalRequired') return;
          ranWhenAsked ??= [...ran];
          if (respond(a.toolCallId, decision)) clearInterval(t);
        }, 20);
        const r = await send(script, over);
        clearInterval(t);
        expect(r.ev.find((e) => e.type === 'approvalRequired')).toMatchObject({
          toolName: 'fake_echo',
          level: 'confirm',
          reason: '假的：echo',
        });
        // 問的時候還沒執行
        expect(ranWhenAsked).toEqual([]);
        expect(ran).toEqual(decision === 'allow' ? ['fake_echo'] : []);
      }
    } finally {
      svc.mcp = old;
    }
  });

  it('App 重開後按允許（2026-12-15）：MCP 還沒給工具時 Mastra 找不到要執行的工具；工具在就照常執行（載入過的從對話紀錄判斷）', async () => {
    const ran: string[] = [];
    const tools = Object.fromEntries(
      Array.from({ length: TOOL_SEARCH_THRESHOLD + 5 }, (_, i) => {
        const id = i === 0 ? 'fake_echo' : `fake_tool${i}`;
        return [
          id,
          createTool({
            id,
            description: i === 0 ? '回聲：把收到的文字原樣回傳（echo）' : `第 ${i} 個工具`,
            inputSchema: z.object({ text: z.string().optional() }),
            execute: async (input: { text?: string }) => (ran.push(id), { echo: input.text }),
          }),
        ];
      }),
    );
    const mcpWith = (t: Record<string, unknown>, onTools = () => {}) =>
      ({
        toolsFor: () => (onTools(), t),
        owns: (n: string) => n.startsWith('fake_'),
        outputDir: () => undefined,
        ask: () => (toolName: string) =>
          toolName === 'fake_echo' ? { level: 'confirm', reason: '假的：echo' } : undefined,
      }) as unknown as McpManager;
    const script = `TOOLCALLS ${JSON.stringify([
      { name: 'search_tools', args: { query: 'echo 回聲' } },
      { name: 'load_tool', args: { toolName: 'fake_echo' } },
      { name: 'fake_echo', args: { text: '你好' } },
    ])}`;
    const over = { mcpServers: ['x'], resourceId: 'rs' } as Partial<AgentChatSendArgs>;
    const old = svc.mcp;
    try {
      for (const connected of [false, true]) {
        ran.length = 0;
        svc.mcp = mcpWith(tools);
        const { send, events } = makeQueue();
        void send(script, over);
        await until(() => events.some((e) => e.type === 'approvalRequired'), '確認卡');
        const asked = events.find((e) => e.type === 'approvalRequired')!;
        // 重開：新的 MastraService 從資料庫找回暫停中的回答
        const again = new MastraService({ dataDir: dir, debugTools: true });
        const back = chatQueue(again, () => chatArgs(cfg(), dir, { resourceId: 'rs', mcpServers: ['x'] }));
        const evs = back.events;
        // 拿 MCP 工具（可能要等連線）之前，「使用者已回覆」已經送出：按了允許畫面馬上有反應
        let respondedFirst = false;
        again.mcp = mcpWith(
          connected ? tools : {},
          () => (respondedFirst = evs.some((e) => e.type === 'userResponded')),
        );
        back.q.adopt({ runId: asked.runId, threadId: asked.threadId, toolCallId: asked.toolCallId });
        back.q.respond(
          asked.runId,
          { decision: 'allow' },
          chatArgs(cfg(), dir, { threadId: asked.threadId, resourceId: 'rs', mcpServers: ['x'] }),
        );
        await back.finished(asked.runId);
        const result = evs.find((e) => e.type === 'toolResult');
        expect(respondedFirst).toBe(true);
        if (connected) {
          expect(ran).toEqual(['fake_echo']);
          expect(JSON.stringify(result)).toContain('你好');
        } else {
          expect(ran).toEqual([]);
          // 跟使用者看到的一樣：Tool "playwright_browser_close" not found
          expect(JSON.stringify(result)).toContain('Tool \\"fake_echo\\" not found');
        }
      }
    } finally {
      svc.mcp = old;
    }
  });
});

describe('Skill（第二版，09 §17）', () => {
  const skillDir = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-'));
    const d = path.join(root, 'skill-7f3a');
    fs.mkdirSync(d);
    fs.writeFileSync(
      path.join(d, 'SKILL.md'),
      '---\nname: skill-7f3a\ndescription: "使用者要寫週報時使用"\nmetadata: {"displayName":"整理週報"}\n---\n\n# 整理週報\n照三段整理。\n',
    );
    return d;
  };
  const lastReq = () => llm.requests.filter((x) => x.body.stream).at(-1)!.body;
  const sys = () => JSON.stringify((lastReq().messages as { role: string }[]).filter((m) => m.role === 'system'));
  const toolNames = () => ((lastReq().tools ?? []) as { function: { name: string } }[]).map((t) => t.function.name);
  /** 這次附上的資訊（提問前面那一則 user，spikes/23） */
  const ctx = () => JSON.stringify((lastReq().messages as { role: string }[]).filter((m) => m.role === 'user').at(-2));

  it('啟用的 Skill：原生的清單附在指示裡、有 skill 工具；沒啟用就沒有', async () => {
    const { send } = makeQueue();
    await send('你好', { skills: [skillDir()] } as Partial<AgentChatSendArgs>);
    expect(sys()).toContain('skill-7f3a');
    expect(toolNames()).toEqual(expect.arrayContaining(['skill', 'skill_read']));
    await send('你好');
    expect(toolNames()).not.toContain('skill');
  });

  it('打 / 指定：這次附上的資訊多一句請它啟用（決定 ① A；不在最前面的指示裡，spikes/23）；沒指定時沒有這句', async () => {
    const { send } = makeQueue();
    const d = skillDir();
    await send('這週做了報價系統', {
      skills: [d],
      skill: { id: 'skill-7f3a', name: '整理週報' },
    } as Partial<AgentChatSendArgs>);
    expect(ctx()).toContain('使用者這次指定了 Skill「整理週報」（skill-7f3a）：請先用 skill 工具啟用它');
    expect(sys()).not.toContain('使用者這次指定了 Skill');
    await send('你好', { skills: [d] } as Partial<AgentChatSendArgs>);
    expect(ctx()).not.toContain('使用者這次指定了 Skill');
  });

  it('模型啟用 Skill：拿到做法（Mastra 的 skill 工具）', async () => {
    const { send } = makeQueue();
    const r = await send(`TOOLCALLS ${JSON.stringify([{ name: 'skill', args: { name: 'skill-7f3a' } }])}`, {
      skills: [skillDir()],
    } as Partial<AgentChatSendArgs>);
    const res = r.ev.find((e) => e.type === 'toolResult');
    expect(JSON.stringify(res)).toContain('照三段整理');
  });

  it('任務卡（09 §19 決定 ⑤，技術驗證 103、104）：提問就是任務的指令（Main 組好送來），這次附上的資訊不另外加一句；提問記著任務卡和回答 ID，開啟對話讀得回來（回答上方那一行從提問讀）', async () => {
    const { send } = makeQueue();
    const taskCard = { id: 'task-card1', name: '整理下載', prompt: '把下載資料夾依類型分類', extra: '只要這個月的' };
    const text = '把下載資料夾依類型分類\n只要這個月的';
    const r = await send(text, { resourceId: 'tc', taskCard } as Partial<AgentChatSendArgs>);
    expect(ctx()).not.toContain('整理下載');
    expect(ctx()).not.toContain('把下載資料夾依類型分類');
    const thread = await svc.getThread(r.threadId, 'tc');
    expect(thread.find((m) => m.role === 'user')).toMatchObject({ text, asked: { taskCard }, runId: r.runId });
    expect(thread.find((m) => m.role === 'assistant')).not.toHaveProperty('taskCard');
  });

  it('提問指定的 Skill、任務卡（2026-12-15）：記在提問的 metadata（重試時再送）；確認卡接回的那一段也記下這個回答（提問、Skill、任務卡）', async () => {
    const { send, events, respond } = makeQueue();
    const skill = { id: 'skill-7f3a', name: '整理' };
    const taskCard = { id: 'task-n1', name: '新聞', prompt: '整理新聞，附上連結' };
    const running: unknown[] = [];
    const oldBridge = svc.bridge;
    // 接回的那一段執行工具時看「正在回答」記了什麼
    svc.bridge = {
      request: async () => {
        running.push(...JSON.parse(fs.readFileSync(path.join(dir, 'running-answers.json'), 'utf8')));
        return 'skill-1';
      },
    } as never;
    const t = setInterval(() => {
      const a = events.find((e) => e.type === 'approvalRequired');
      if (a?.type === 'approvalRequired' && respond(a.toolCallId, 'allow')) clearInterval(t);
    }, 20);
    try {
      const draft = { name: 'n', description: 'd', instructions: 'i' };
      const r = await send(`TOOLCALLS ${JSON.stringify([{ name: 'skill_create', args: draft }])}`, {
        resourceId: 'ask',
        skill,
        taskCard,
      } as Partial<AgentChatSendArgs>);
      expect(r.ev.some((e) => e.type === 'approvalRequired')).toBe(true);
      const msgs = await svc.getThread(r.threadId, 'ask');
      expect(msgs.find((m) => m.role === 'user')?.asked).toEqual({ skill, taskCard });
      expect(running.filter((x) => (x as { runId: string }).runId === r.runId)).toEqual([
        expect.objectContaining({ asked: { skill, taskCard } }),
      ]);
    } finally {
      clearInterval(t);
      svc.bridge = oldBridge;
    }
  });

  it('任務執行的對話（09 §19）：先建好，固定標題不被蓋掉，清單帶著任務', async () => {
    const { send } = makeQueue();
    const task = { id: 'task-abc', name: '週報', at: '2026-12-04T08:00:00.000Z', title: '週報（12/4）' };
    const r = await send('整理這週的週報', {
      threadId: 'thread-task-1',
      resourceId: 'tk',
      task,
    } as Partial<AgentChatSendArgs>);
    expect(r.ev.at(-1)?.type).toBe('finish');
    const list = await svc.listThreads('tk');
    expect(list[0]).toMatchObject({
      id: 'thread-task-1',
      title: '週報（12/4）',
      task: { id: 'task-abc', name: '週報', at: task.at },
    });
  });

  it('從對話存成 Skill（步驟 6、09 §21）：一直有 skill_create；跳確認卡（危險等級），按了才經 Main 存，取消就回報取消', async () => {
    const { send, events, respond } = makeQueue();
    const draft = { name: '報價單計算', description: '要算報價單時使用', instructions: '1. 加總\n2. 加 5% 稅' };
    const saved: unknown[] = [];
    const oldBridge = svc.bridge;
    // Main 存好回傳 ID（agent-requests.ts 的 skills.save）
    svc.bridge = {
      request: async (fn: string, a: unknown) => {
        saved.push([fn, a]);
        return 'skill-7f3a';
      },
    } as never;
    const answer = (d: 'allow' | 'deny') => {
      const t = setInterval(() => {
        const a = events.find((e) => e.type === 'approvalRequired' && e.toolName === 'skill_create');
        if (a && a.type === 'approvalRequired' && respond(a.toolCallId, d)) clearInterval(t);
      }, 20);
    };
    const call = `TOOLCALLS ${JSON.stringify([{ name: 'skill_create', args: draft }])}`;
    answer('allow');
    const r = await send(call);
    expect(toolNames()).toContain('skill_create');
    const ask = r.ev.find((e) => e.type === 'approvalRequired');
    expect(ask).toMatchObject({ toolName: 'skill_create', args: draft, reason: '新增 Skill「報價單計算」' });
    // 結果帶 ID：模型之後建立任務才填得對（技術驗證 56）
    expect(JSON.stringify(r.ev.find((e) => e.type === 'toolResult'))).toContain(
      '已存成 Skill「報價單計算」（skill-7f3a）',
    );
    expect(saved).toEqual([['skills.save', { draft, resourceId: 'me', threadId: expect.any(String) }]]);
    events.length = 0;
    answer('deny');
    const r2 = await send(call);
    expect(JSON.stringify(r2.ev.find((e) => e.type === 'toolResult'))).toContain(
      '使用者在確認卡上按了取消，Skill 沒有存',
    );
    expect(saved).toHaveLength(1);
    svc.bridge = oldBridge;
  });
});

describe('回答收尾只讀這個回答的訊息（技術驗證 41）', () => {
  it('同一個對話第二次回答：收尾讀的都有 dateRange（不讀整段）；預覽、紀錄照常', async () => {
    const { send } = makeQueue();
    const first = await send('第一題');
    const calls: { perPage?: unknown; filter?: { dateRange?: { start?: Date } } }[] = [];
    const recall = svc.memory.recall.bind(svc.memory);
    svc.memory.recall = ((a: Parameters<typeof recall>[0]) => {
      calls.push(a as never);
      return recall(a);
    }) as typeof recall;
    try {
      const second = await send('第二題', { threadId: first.threadId });
      expect(second.ev.at(-1)).toMatchObject({ type: 'finish', reason: 'complete' });
    } finally {
      svc.memory.recall = recall;
    }
    const full = calls.filter((c) => c.perPage === false && !c.filter?.dateRange);
    console.log(
      'recall 呼叫',
      JSON.stringify(calls.map((c) => ({ perPage: c.perPage, since: !!c.filter?.dateRange }))),
    );
    expect(full).toEqual([]);
    expect(calls.some((c) => c.filter?.dateRange?.start)).toBe(true);
    const msgs = await svc.getThread(first.threadId, 'me');
    expect(msgs.map((m) => [m.role, m.text])).toEqual([
      ['user', '第一題'],
      ['assistant', FAKE_REPLY],
      ['user', '第二題'],
      ['assistant', FAKE_REPLY],
    ]);
    expect((await svc.listThreads('me')).find((x) => x.id === first.threadId)?.preview).toBe(FAKE_REPLY);
  });
});

describe('整理長對話（觀察記憶，技術驗證 52、UI-16）', () => {
  /** 一段很長的舊對話（直接寫進資料庫，超過觀察記憶的門檻 3 萬 token） */
  const seedLong = async (threadId: string) => {
    await svc.memory.createThread({ threadId, resourceId: 'me', title: '長對話' });
    const t0 = Date.now() - 3600_000;
    const msgs = Array.from({ length: 60 }, (_, i) => ({
      id: `long-${threadId}-${i}`,
      role: i % 2 ? 'assistant' : 'user',
      createdAt: new Date(t0 + i * 1000),
      threadId,
      resourceId: 'me',
      content: {
        format: 2,
        parts: [{ type: 'text', text: `第 ${i} 段：` + '這是測試用的長對話內容，用來超過整理的門檻。'.repeat(80) }],
      },
    }));
    await svc.memory.saveMessages({ messages: msgs as never });
  };
  const organizerRequests = (from: number) =>
    llm.requests.slice(from).filter((r) => JSON.stringify(r.body.messages ?? []).includes('memory consciousness'));

  it('對話很長時先整理：送「整理之前的對話」開始、結束；整理用使用者選的模型和 Key；重開後那一行在整理的位置、有秒數', async () => {
    const { send } = makeQueue();
    const threadId = `thread-${crypto.randomUUID()}`;
    await seedLong(threadId);
    const from = llm.requests.length;
    const r = await send('前面講了什麼？', { threadId });
    const org = r.ev.flatMap((e) => (e.type === 'organize' ? [e.phase] : []));
    expect(org).toEqual(['start', 'end']);
    expect(r.ev.at(-1)).toMatchObject({ type: 'finish', reason: 'complete' });
    const reqs = organizerRequests(from);
    expect(reqs.length).toBeGreaterThan(0);
    // auto 用的是這次回答的模型和 Key（不是 Mastra 換的便宜型號、不是環境變數的 Key；Mastra 升級時這裡會發現）
    for (const q of reqs) {
      expect(q.body.model).toBe('fake-model');
      expect(q.auth).toBe(`Bearer ${KEY}`);
    }
    const last = (await svc.getThread(threadId, 'me')).at(-1)!;
    expect(last.parts?.map((p) => p.type)).toEqual(['organize', 'text']);
    expect(last.parts?.[0]).toMatchObject({ type: 'organize', sec: expect.any(Number) });
  });

  it('門檻跟著這次回答的模型：上下文長度很大時還沒到門檻，不整理（技術驗證 76）', async () => {
    const { send } = makeQueue();
    const threadId = `thread-${crypto.randomUUID()}`;
    await seedLong(threadId);
    const from = llm.requests.length;
    const r = await send('前面講了什麼？', { threadId, llm: { ...cfg(), contextTokens: 2_000_000 } });
    expect(r.ev.some((e) => e.type === 'organize')).toBe(false);
    expect(r.ev.at(-1)).toMatchObject({ type: 'finish', reason: 'complete' });
    expect(organizerRequests(from)).toEqual([]);
  });

  it('回答中途整理（工具讀進很多內容後超過門檻）：重開後那一行排在工具後面、回答前面（UI-16，2026-12-11）', async () => {
    const { send } = makeQueue();
    const docs = fs.mkdtempSync(path.join(os.tmpdir(), 'organize-mid-'));
    fs.writeFileSync(path.join(docs, 'big.txt'), '這是很長的檔案內容，用來超過整理的門檻。'.repeat(1500));
    const name = path.basename(docs);
    const r = await send(`TOOLCALLS [{"name":"mastra_workspace_read_file","args":{"path":"/${name}/big.txt"}}]`, {
      folders: [docs],
      llm: { ...cfg(), contextTokens: 20_000 },
    });
    const live = r.ev.flatMap((e) =>
      e.type === 'toolResult' ? ['tool'] : e.type === 'organize' ? [e.phase] : e.type === 'text' ? ['text'] : [],
    );
    expect([...new Set(live)]).toEqual(['tool', 'start', 'end', 'text']);
    const last = (await svc.getThread(r.threadId, 'me')).at(-1)!;
    expect(last.parts?.map((p) => p.type)).toEqual(['tool', 'organize', 'text']);
  });

  it('個人檔案關掉時不整理、不送那一行', async () => {
    const { send } = makeQueue();
    const threadId = `thread-${crypto.randomUUID()}`;
    await seedLong(threadId);
    const from = llm.requests.length;
    const r = await send('前面講了什麼？', { threadId, organizeOff: true });
    expect(r.ev.some((e) => e.type === 'organize')).toBe(false);
    expect(r.ev.at(-1)).toMatchObject({ type: 'finish', reason: 'complete' });
    expect(organizerRequests(from)).toEqual([]);
    expect((await svc.getThread(threadId, 'me')).at(-1)!.parts?.some((p) => p.type === 'organize')).toBe(false);
  });
});
