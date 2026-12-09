// 技術驗證 53：還沒整理過的短對話，整理長對話（觀察記憶）開和關，送給模型的內容有沒有不一樣
// 起因：2026-12-09 使用者試用時 gemma 回答亂掉（數字一直換成阿拉伯文、印地文），對話才 8 則、日誌沒有整理過
// 做法：同一段假對話（有思考過程、工具呼叫）寫進兩個對話，各送一句，比對假伺服器收到的主要請求
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/53-om-prompt-diff/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const KEY = 'k';
let llm: FakeLlm;
let svc: MastraService;
let dir: string;
beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike53-'));
  svc = new MastraService({ dataDir: dir });
});
afterAll(() => llm.close());

const cfg = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: '假',
  model: 'fake-model',
  url: llm.url,
  apiKey: KEY,
  vision: false,
  reasoning: true,
});

async function seed(threadId: string) {
  await svc.memory.createThread({ threadId, resourceId: 'me', title: 't' });
  const t0 = Date.now() - 600_000;
  const turns = [
    ['user', [{ type: 'text', text: '幫我看看怎麼整理影片' }]],
    [
      'assistant',
      [
        { type: 'reasoning', reasoning: '', details: [{ type: 'text', text: '先列出資料夾。' }] },
        { type: 'text', text: '目前有 6 個 mp4，建議按月份分類：/Videos/2026/11' },
      ],
    ],
    ['user', [{ type: 'text', text: '方案2' }]],
    [
      'assistant',
      [
        { type: 'reasoning', reasoning: '', details: [{ type: 'text', text: '使用者選方案二。' }] },
        { type: 'text', text: '好，請告訴我分類規則。' },
      ],
    ],
  ] as const;
  await svc.memory.saveMessages({
    messages: turns.map(([role, parts], i) => ({
      id: `${threadId}-${i}`,
      role,
      threadId,
      resourceId: 'me',
      createdAt: new Date(t0 + i * 1000),
      content: { format: 2, parts },
    })) as never,
  });
}

async function send(threadId: string, organizeOff: boolean) {
  const events: ChatEvent[] = [];
  const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: () => ({ provider: '假', model: 'fake-model' }),
  });
  const from = llm.requests.length;
  const r = q.send({
    text: '還是用方案一？',
    threadId,
    resourceId: 'me',
    llm: cfg(),
    maxSteps: 5,
    nickname: '小明',
    assistantName: '',
    folders: [],
    appDataDir: dir,
    ...(organizeOff ? { organizeOff: true } : {}),
  } as AgentChatSendArgs);
  for (let i = 0; i < 200 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++)
    await new Promise((x) => setTimeout(x, 50));
  return llm.requests.slice(from).filter((x) => x.body.stream);
}

it('開和關送出的內容', async () => {
  await seed('t-off');
  await seed('t-on');
  const off = await send('t-off', true);
  const on = await send('t-on', false);
  const out = { off: off.map((x) => x.body.messages), on: on.map((x) => x.body.messages) };
  fs.writeFileSync('spikes/53-om-prompt-diff/out.json', JSON.stringify(out, null, 2));
  const a = JSON.stringify(out.off[0]);
  const b = JSON.stringify(out.on[0]).replaceAll('t-on', 't-off');
  console.log('requests', off.length, on.length, 'chars', a.length, b.length, 'same', a === b);
});
