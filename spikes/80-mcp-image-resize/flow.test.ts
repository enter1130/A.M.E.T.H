// 技術驗證 80 第 2 部分（2026-12-14）：MCP 工具加上 toModelOutput（Mastra 原生），大圖只縮一次、存起來重複用？
// 跟 App 一樣：MastraService＋真的 McpManager＋假 LLM（只驗 Mastra 的運作，不連 gemma）
// App 的程式不改：測試裡把 McpManager.toolsFor 回傳的工具加上 toModelOutput。
// 縮圖用假的（換成一張 1×1 PNG、等 50 毫秒，代表請 Main 縮；第 1 部分已經量過 nativeImage）
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/80-mcp-image-resize/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';

const DIR = 'spikes/80-mcp-image-resize';
const KEY = 'k';
const SMALL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const BIG = fs.readFileSync(path.join(DIR, 'data', 'noise-1600.png')).toString('base64');
const BIG_HEAD = BIG.slice(200, 260); // 大圖中間的一段，用來找請求裡有沒有原圖
let llm: FakeLlm;
let svc: MastraService;
let dir: string;
const calls: string[] = [];
const reads: string[] = [];
const innerOut: string[] = [];
const out: Record<string, unknown> = {};

type Item = { type: string; text?: string; data?: string; mimeType?: string };
/** 加上的 toModelOutput：照 Mastra 原本的規則轉成 content，圖片換成縮過的（假的） */
async function toModelOutput(result: unknown) {
  calls.push(new Date().toISOString());
  const content = (result as { content?: Item[] })?.content;
  if (!Array.isArray(content)) return { type: 'json', value: result };
  await new Promise((r) => setTimeout(r, 50));
  return {
    type: 'content',
    value: content.map((i) =>
      i.type === 'image'
        ? { type: 'media', data: (i.data?.length ?? 0) > 1_000_000 ? SMALL : i.data, mediaType: i.mimeType ?? 'image/png' }
        : { type: 'text', text: String(i.text ?? JSON.stringify(i)) },
    ),
  };
}

beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY, models: ['fake-model'] });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike80-'));
  svc = new MastraService({ dataDir: dir });
  let ready = false;
  const mcp = new McpManager((s) => (ready ||= s.state === 'connected'));
  svc.mcp = mcp;
  mcp.configure([
    {
      id: 'mcp-1',
      name: 'Big',
      type: 'local',
      command: process.execPath,
      args: [path.resolve(DIR, 'big-mcp-server.ts')],
      permissions: { shot: 'allow', structured: 'allow' },
    },
  ]);
  for (let t = 0; t < 30_000 && !ready; t += 50) await new Promise((r) => setTimeout(r, 50));
  // Mastra 包好的原始工具（McpManager 裡的）有沒有自己的 toModelOutput
  const conn = [...(mcp as unknown as { conns: Map<string, { tools: Record<string, { toModelOutput?: unknown }> }> }).conns.values()][0]!;
  out.原始工具有沒有toModelOutput = Object.fromEntries(
    Object.entries(conn.tools).map(([n, t]) => [n, typeof t.toModelOutput === 'function']),
  );
  const orig = mcp.toolsFor.bind(mcp);
  mcp.toolsFor = (...a: Parameters<typeof orig>) => {
    const tools = orig(...a) as Record<string, { toModelOutput?: unknown }>;
    out.App包過的工具有沒有toModelOutput = Object.fromEntries(
      Object.entries(tools).map(([n, t]) => [n, typeof t.toModelOutput === 'function']),
    );
    for (const [n, t] of Object.entries(tools)) {
      // Mastra 原本的（有 outputSchema 的工具才有）：先讓它轉，再換掉太大的圖
      const inner = conn.tools[n.replace(/^big_/, '')]?.toModelOutput as ((o: unknown) => unknown) | undefined;
      t.toModelOutput = async (o: unknown) => {
        if (!inner) return toModelOutput(o);
        calls.push('inner');
        const m = (await inner(o)) as { type: string; value?: { type: string; data?: string }[] };
        innerOut.push(JSON.stringify(m).slice(0, 300));
        return m;
      };
    }
    return tools;
  };
});
afterAll(async () => {
  svc.mcp?.configure([]);
  await llm.close();
  out.Mastra原本的toModelOutput給的 = innerOut;
  fs.writeFileSync(path.join(DIR, 'out-flow.json'), JSON.stringify(out, null, 2));
});

const cfg: LlmConfig = {
  kind: 'openai-compatible',
  providerName: '假伺服器',
  model: 'fake-model',
  url: '',
  apiKey: KEY,
  vision: true,
  reasoning: false,
};
async function send(text: string, threadId?: string) {
  const events: ChatEvent[] = [];
  const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: () => ({ provider: 'x', model: 'x' }),
  });
  const r = q.send({
    text,
    resourceId: 'me',
    llm: { ...cfg, url: llm.url },
    maxSteps: 10,
    nickname: '',
    assistantName: '',
    folders: [],
    appDataDir: dir,
    mcpServers: ['mcp-1'],
    ...(threadId ? { threadId } : {}),
  } as AgentChatSendArgs);
  for (let i = 0; i < 1200 && !events.some((e) => e.type === 'finish'); i++) await new Promise((x) => setTimeout(x, 50));
  return { ...r, events };
}
const lastRequest = () => JSON.stringify(llm.requests.filter((x) => x.body.stream).at(-1)!.body.messages);
const call = (name: string) => `TOOLCALLS ${JSON.stringify([{ name: `big_${name}`, args: {} }])}`;

describe('技術驗證 80 第 2 部分', () => {
  for (const tool of ['shot', 'structured']) {
    it(tool, async () => {
      calls.length = 0;
      const r = await send(call(tool));
      out[tool + '_除錯'] = { 事件: r.events.map((e) => e.type), 工具: (llm.requests.filter((x) => x.body.stream)[0]?.body.tools as { function?: { name?: string } }[] | undefined)?.map((x) => x.function?.name), 請求數: llm.requests.length, 工具結果事件: JSON.stringify(r.events.find((e) => e.type === 'toolResult')).slice(0, 600) };
      const step2 = lastRequest();
      const n1 = calls.length;
      await send('剛才看到什麼？', r.threadId);
      const next = lastRequest();
      out[tool + '_下一題請求'] = (JSON.parse(next) as { role: string; content: unknown }[]).map((m) => [m.role, JSON.stringify(m.content).slice(0, 160)]);
      // 資料庫：原始結果、Mastra 存的 modelOutput
      const msgs = (await svc.memory.recall({ threadId: r.threadId, resourceId: 'me', perPage: false })).messages as unknown as {
        content: { parts?: { type: string; toolInvocation?: { result?: unknown }; providerMetadata?: { mastra?: { modelOutput?: unknown } } }[] };
      }[];
      const inv = msgs.flatMap((m) => m.content.parts ?? []).find((p) => p.type === 'tool-invocation')!;
      const raw = JSON.stringify(inv.toolInvocation?.result ?? null);
      const mo = JSON.stringify(inv.providerMetadata?.mastra?.modelOutput ?? null);
      // 重開對話：畫面的圖（UI-20 從原始結果存進附件）
      const t = (await svc.getThread(r.threadId, 'me', dir)).flatMap((m) => m.parts ?? []).find((p) => p.type === 'tool');
      const img = t?.type === 'tool' ? t.images?.[0] : undefined;
      const imgBytes = img ? fs.statSync(path.join(dir, 'attachments', r.threadId, img.file)).size : 0;
      out[tool + '_資料庫'] = { raw: raw.slice(0, 400), 長度: raw.length, metadata: JSON.stringify(inv.providerMetadata ?? null).slice(0, 300) };
      out[tool] = {
        錯誤: r.events.find((e) => e.type === 'error') ?? null,
        第一題結束時toModelOutput跑了幾次: n1,
        第二題結束時toModelOutput跑了幾次: calls.length,
        第二步請求有縮過的圖: step2.includes(SMALL),
        第二步請求有原圖: step2.includes(BIG_HEAD),
        第二步請求說圖太大沒送: step2.includes('太大'),
        下一題請求有縮過的圖: next.includes(SMALL),
        下一題請求有原圖: next.includes(BIG_HEAD),
        資料庫原始結果還是原圖: raw.includes(BIG_HEAD),
        資料庫有Mastra存的modelOutput: mo !== 'null',
        modelOutput是縮過的: mo.includes(SMALL) && !mo.includes(BIG_HEAD),
        重開對話畫面的圖大小: imgBytes,
        原圖大小: Buffer.from(BIG, 'base64').length,
      };
      console.log(tool, JSON.stringify(out[tool], null, 2));
      expect(true).toBe(true);
    });
  }
});
