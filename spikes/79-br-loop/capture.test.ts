// 技術驗證 79 第二輪：被打斷的那則回答（只有思考、沒寫回答），App 送「繼續」時實際送給伺服器的內容
// 做法：跟 App 一樣用 MastraService＋ChatQueue，伺服器換成本機的假伺服器：只記下收到的請求、回 503，**不送給公司的伺服器**。
// 對話紀錄是假的：
//   R：被打斷的那則只有思考（技術驗證 79 的 A）
//   T：被打斷的那則有思考、一次工具呼叫和結果，沒有回答（跟使用者那次一樣）
//   N：沒有被打斷的那則（技術驗證 79 的 C）
// 請求存到 spikes/79-br-loop/data/（不進版控），再用 render.py 套進伺服器的樣板（spikes/13）看模型收到的文字
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/79-br-loop/vitest.config.ts capture
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const OUT = 'spikes/79-br-loop/data';
const PROFILE = 'p';
let captured: unknown[] = [];
let server: http.Server;
let base = '';
let svc: MastraService;
let dataDir: string;

beforeAll(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = Buffer.concat(chunks).toString('utf8');
    if (req.method === 'POST' && body) captured.push(JSON.parse(body));
    res.writeHead(503, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: 'spike: not forwarded' } }));
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', () => ok()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike79c-'));
  svc = new MastraService({ dataDir });
});
afterAll(() => server?.close());

const think = (text: string) => ({ type: 'reasoning', reasoning: '', details: [{ type: 'text', text }] });
const TABLE = '| 目標 | 項目 |\n| --- | --- |\n| 技術挑戰 | 2-1 導入推論服務<br>2-2 縮短回應時間 |';

async function seed(threadId: string, v: 'R' | 'T' | 'N') {
  await svc.memory.createThread({ threadId, resourceId: PROFILE, title: '績效自評報告' });
  const t0 = Date.now() - 600_000;
  const cut: unknown[] =
    v === 'R'
      ? [think('The user wants tables. Draft:\n| 具體執行內容 | 成果 |\n| --- | --- |\n\n*Let\'s go.*')]
      : [
          think('The user wants tables. First read the current page.'),
          {
            type: 'tool-invocation',
            toolInvocation: {
              state: 'result',
              toolCallId: 'call_cut1',
              toolName: 'notion_notion-fetch',
              args: { id: 'page-1' },
              result: { content: [{ type: 'text', text: '# 2026 年度績效評估報告\n## 二、詳細績效分析' }] },
            },
          },
          { type: 'step-start' },
        ];
  const turns: [string, unknown[]][] = [
    ['user', [{ type: 'text', text: `<附件 name="目標.xlsx" file="1-0-目標.xlsx" kind="office" 說明="試算表">\n${TABLE}\n</附件>\n整理成報告` }]],
    ['assistant', [think('整理成報告。'), { type: 'text', text: '## 2026 年度績效評估報告\n內容略。' }]],
    ['user', [{ type: 'text', text: '不太對，要表格，內容我自己提供' }]],
    ...(v === 'N' ? [] : ([['assistant', cut]] as [string, unknown[]][])),
  ];
  await svc.memory.saveMessages({
    messages: turns.map(([role, parts], i) => ({
      id: `${threadId}-${i}`,
      role,
      threadId,
      resourceId: PROFILE,
      createdAt: new Date(t0 + i * 1000),
      content: { format: 2, parts },
    })) as never,
  });
}

it('記下 R、T、N 送「繼續」時的請求', async () => {
  for (const v of ['R', 'T', 'N'] as const) {
    captured = [];
    const threadId = `c-${v}`;
    await seed(threadId, v);
    const events: ChatEvent[] = [];
    const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
      runner: svc.runner,
      resumer: svc.resumer,
      describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
    });
    const r = queue.send({
      text: '繼續',
      threadId,
      resourceId: PROFILE,
      llm: { kind: 'openai-compatible', providerName: 'spike', model: 'gemma', url: base, apiKey: 'x', vision: true, reasoning: true },
      maxSteps: 1,
      nickname: '測試者',
      assistantName: '',
      folders: [],
      appDataDir: dataDir,
    } as AgentChatSendArgs);
    for (let i = 0; i < 600 && !events.some((e) => e.runId === r.runId && e.type === 'finish'); i++)
      await new Promise((x) => setTimeout(x, 50));
    // 主要請求（串流的那個）；產生標題那個不用
    const main = captured.find((b) => (b as { stream?: boolean }).stream);
    fs.writeFileSync(`${OUT}/request-${v}.json`, JSON.stringify(main ?? captured, null, 2));
    console.log(v, '請求數', captured.length);
  }
});
