// 技術驗證 41：每次回答完整段對話被讀 3～4 次，到底花多少時間？（README 待辦第 1 項）
// 假資料：暫存資料夾裡的 LibSQL（跟 App 同一套 MastraService），N 輪對話，每輪：提問、回答（含 1 個工具結果和文字）
// 量：Agent 讀整段（recall 全部）、只讀最後一輪（recall + dateRange）、畫面要的整段（getThread：讀＋轉成畫面格式）和它的大小
// 不碰使用者的資料、不呼叫 LLM。執行：PowerShell，專案根目錄 npx vitest run -c spikes/41-thread-read-cost/vitest.config.ts
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, it } from 'vitest';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const OUT = 'spikes/41-thread-read-cost/out.json';
const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync(OUT, JSON.stringify(out, null, 2)));

const RESOURCE = 'me';
/** 每輪的內容大小（照一般使用：提問 200 字、工具結果 3,000 字、回答 800 字） */
const ASK = '幫我整理這個資料夾裡的報告，'.repeat(14);
const TOOL_RESULT = '檔案內容第一段……'.repeat(330);
const ANSWER = '整理好了，重點如下：'.repeat(80);

async function fill(svc: MastraService, threadId: string, turns: number, t0: number) {
  const msgs: unknown[] = [];
  for (let i = 0; i < turns; i++) {
    const at = (k: number) => new Date(t0 + i * 10_000 + k);
    const call = `call-${i}`;
    msgs.push(
      {
        id: crypto.randomUUID(),
        role: 'user',
        createdAt: at(0),
        threadId,
        resourceId: RESOURCE,
        content: { format: 2, parts: [{ type: 'text', text: `${i}：${ASK}` }], content: ASK },
      },
      {
        id: crypto.randomUUID(),
        role: 'assistant',
        createdAt: at(1),
        threadId,
        resourceId: RESOURCE,
        content: {
          format: 2,
          parts: [
            {
              type: 'tool-invocation',
              toolInvocation: { state: 'result', toolCallId: call, toolName: 'readDocument', args: { path: '/報告/a.pdf' }, result: TOOL_RESULT },
            },
            { type: 'text', text: ANSWER },
          ],
          content: ANSWER,
          metadata: { runId: `run-${i}` },
        },
      },
    );
  }
  for (let i = 0; i < msgs.length; i += 200) await svc.memory.saveMessages({ messages: msgs.slice(i, i + 200) as never });
}

/** 跑 n 次取中位數（毫秒） */
async function median(n: number, f: () => Promise<unknown>) {
  const ms: number[] = [];
  for (let i = 0; i < n; i++) {
    const t = performance.now();
    await f();
    ms.push(performance.now() - t);
  }
  ms.sort((a, b) => a - b);
  return Math.round(ms[Math.floor(n / 2)]! * 10) / 10;
}

describe('技術驗證 41：讀整段對話花多少時間', { timeout: 300_000 }, () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 's41-'));

  for (const turns of [20, 100, 500]) {
    it(`${turns} 輪`, async () => {
      const svc = new MastraService({ dataDir: path.join(root, String(turns)) });
      const threadId = `thread-${turns}`;
      await svc.memory.createThread({ threadId, resourceId: RESOURCE, title: '測試' });
      const t0 = Date.now() - turns * 10_000 - 60_000;
      await fill(svc, threadId, turns, t0);
      const lastTurn = new Date(t0 + (turns - 1) * 10_000);
      // 先讀一次暖機（第一次開資料庫）
      await svc.memory.recall({ threadId, resourceId: RESOURCE, perPage: false });

      const full = await median(9, () => svc.memory.recall({ threadId, resourceId: RESOURCE, perPage: false }));
      const since = await median(9, () =>
        svc.memory.recall({ threadId, resourceId: RESOURCE, perPage: false, filter: { dateRange: { start: lastTurn } } }),
      );
      const sinceCount = (
        await svc.memory.recall({ threadId, resourceId: RESOURCE, perPage: false, filter: { dateRange: { start: lastTurn } } })
      ).messages.length;
      const view = await median(9, () => svc.getThread(threadId, RESOURCE));
      const list = await svc.getThread(threadId, RESOURCE);
      const json = JSON.stringify(list);
      const ser = await median(9, async () => JSON.parse(JSON.stringify(list)));
      const db = fs.statSync(path.join(root, String(turns), 'assistant.db')).size;
      out[`${turns} 輪`] = {
        訊息數: turns * 2,
        資料庫大小KB: Math.round(db / 1024),
        'Agent 讀整段 ms': full,
        'Agent 只讀最後一輪 ms': since,
        只讀最後一輪拿到幾則: sinceCount,
        '畫面要的整段（讀＋轉格式）ms': view,
        畫面拿到的大小KB: Math.round(Buffer.byteLength(json) / 1024),
        '傳給畫面（序列化一次）ms': ser,
      };
      console.log(`${turns} 輪`, JSON.stringify(out[`${turns} 輪`]));
    });
  }
});
