// 技術驗證 81（2026-12-14）：Mastra 原生的 hooks.afterToolCall、tool 的 transform（display / transcript）在 App 的流程裡怎麼運作
// (a) afterToolCall：MCP 工具做完會不會呼叫？拿不拿得到工具呼叫 ID、對話 ID、完整結果？確認卡允許後做完的會不會呼叫？
// (b) transform.display / transcript：改不改到我們讀的串流（fullStream 的 tool-result）、重開對話讀到的訊息（memory.recall）、模型看到的內容？
// 跟 App 一樣：MastraService＋ChatQueue＋真的 McpManager＋假 LLM。App 的程式不改：測試裡在 Agent 的 stream / approveToolCall /
// resumeStream 加上 afterToolCall，在 McpManager.toolsFor 回傳的工具加上 transform
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/81-tool-hooks/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Agent } from '@mastra/core/agent';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';
import { Translator } from '../../packages/core/src/translate.js';

const DIR = 'spikes/81-tool-hooks';
const KEY = 'k';
const PNG_HEAD = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB'; // 假截圖的開頭（圖片本身有沒有出現）
let llm: FakeLlm;
let svc: MastraService;
let mcp: McpManager;
let dir: string;
const out: Record<string, unknown> = {};

type HookRec = Record<string, unknown>;
const hooks: HookRec[] = [];
const transforms: { target: string; phase: string; toolCallId: string }[] = [];
const streamResults: unknown[] = [];

const hasImageData = (v: unknown) => JSON.stringify(v ?? null).includes(PNG_HEAD);
const strip = (target: string) => (c: { output?: unknown; phase: string; toolCallId: string }) => {
  transforms.push({ target, phase: c.phase, toolCallId: c.toolCallId });
  const o = c.output as { content?: { type: string; data?: string }[] } | undefined;
  return {
    [`__${target}`]: true,
    content: (o?.content ?? []).map((i) => (i.type === 'image' ? { type: 'image', 拿掉: true } : i)),
  };
};

function serverCfg(permission: 'allow' | 'ask'): McpServerConfig {
  return {
    id: 'mcp-1',
    name: 'Fake',
    type: 'local',
    command: process.execPath,
    args: [path.resolve('packages/core/src/testing/fake-mcp-server.ts')],
    env: { FAKE_SNAPSHOT: '1' },
    permissions: { snapshot: permission },
  } as McpServerConfig;
}

beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY, models: ['fake-model'] });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike81-'));
  svc = new MastraService({ dataDir: dir });
  let ready = false;
  mcp = new McpManager((s) => (ready ||= s.state === 'connected'));
  svc.mcp = mcp;
  mcp.configure([serverCfg('allow')]);
  for (let t = 0; t < 30_000 && !ready; t += 50) await new Promise((r) => setTimeout(r, 50));

  // (a) 每次執行都加上 afterToolCall（App 已經用 per-execution 的 hooks.beforeToolCall，同一個地方）
  const after = async (c: { toolName: string; output?: unknown; error?: unknown; context?: unknown }) => {
    const ctx = (c.context ?? {}) as Record<string, unknown>;
    const agent = (ctx.agent ?? {}) as Record<string, unknown>;
    const rc = ctx.requestContext as { get?: (k: string) => unknown; keys?: () => Iterable<string> } | undefined;
    hooks.push({
      toolName: c.toolName,
      有結果: c.output !== undefined,
      結果有圖片本身: hasImageData(c.output),
      有錯誤: c.error !== undefined,
      context的欄位: Object.keys(ctx),
      agent的欄位: Object.keys(agent),
      toolCallId: agent.toolCallId ?? ctx.toolCallId,
      threadId: agent.threadId ?? ctx.threadId,
      resourceId: agent.resourceId ?? ctx.resourceId,
      requestContext的欄位: rc?.keys ? [...rc.keys()] : null,
    });
  };
  const withAfter = (opts: Record<string, unknown> | undefined) => ({
    ...(opts ?? {}),
    hooks: { ...((opts?.hooks as object | undefined) ?? {}), afterToolCall: after },
  });
  const proto = Agent.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const name of ['stream', 'approveToolCall', 'declineToolCall', 'resumeStream']) {
    const orig = proto[name]!;
    proto[name] = function (this: unknown, ...a: unknown[]) {
      // stream(messages, options)；approveToolCall(options)；resumeStream(resumeData, options)
      const i = name === 'approveToolCall' || name === 'declineToolCall' ? 0 : 1;
      a[i] = withAfter(a[i] as Record<string, unknown> | undefined);
      return orig.apply(this, a);
    };
  }

  // (b) MCP 工具加上 transform：display 和 transcript 各自做記號、拿掉圖片本身
  const orig = mcp.toolsFor.bind(mcp);
  mcp.toolsFor = (...a: Parameters<typeof orig>) => {
    const tools = orig(...a) as Record<string, { transform?: unknown }>;
    for (const t of Object.values(tools))
      t.transform = { display: { output: strip('display') }, transcript: { output: strip('transcript') } };
    return tools;
  };

  // 我們讀的串流：Translator 收到的 tool-result 原本長什麼樣
  const push = Translator.prototype.push;
  Translator.prototype.push = function (chunk: { type: string; payload?: Record<string, unknown> }) {
    if (chunk.type === 'tool-result') streamResults.push(chunk.payload?.result);
    return push.call(this, chunk as never);
  } as typeof push;
});

afterAll(async () => {
  svc.mcp?.configure([]);
  await llm.close();
  fs.writeFileSync(path.join(DIR, 'out.json'), JSON.stringify(out, null, 2));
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
function queue(events: ChatEvent[]) {
  return new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: () => ({ provider: 'x', model: 'x' }),
  });
}
const args = (text: string, threadId?: string): AgentChatSendArgs =>
  ({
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
  }) as AgentChatSendArgs;
const until = async (ok: () => boolean, ms = 60_000) => {
  for (let t = 0; t < ms && !ok(); t += 50) await new Promise((r) => setTimeout(r, 50));
  return ok();
};
const streamReqs = () => llm.requests.filter((x) => x.body.stream);
const CALL = `TOOLCALLS ${JSON.stringify([{ name: 'fake_snapshot', args: {} }])}`;

async function stored(threadId: string) {
  const msgs = (await svc.memory.recall({ threadId, resourceId: 'me', perPage: false })).messages as unknown as {
    content: { parts?: { type: string; toolInvocation?: { toolCallId?: string; result?: unknown } }[] };
  }[];
  return msgs.flatMap((m) => m.content.parts ?? []).filter((p) => p.type === 'tool-invocation');
}

describe('技術驗證 81', () => {
  it('A：工具直接執行（允許）', async () => {
    hooks.length = transforms.length = streamResults.length = 0;
    const events: ChatEvent[] = [];
    const q = queue(events);
    const before = streamReqs().length;
    const r = q.send(args(CALL));
    await until(() => events.some((e) => e.type === 'finish'));
    const reqs = streamReqs().slice(before);
    const inv = await stored(r.threadId);
    const toolEv = events.find((e) => e.type === 'toolResult');
    out.A = {
      事件: events.map((e) => e.type),
      afterToolCall: hooks.slice(),
      真正的工具呼叫ID: (events.find((e) => e.type === 'toolCall') as { toolCallId?: string } | undefined)?.toolCallId,
      對話ID: r.threadId,
      transform被呼叫: transforms.slice(),
      串流的toolResult是display的: JSON.stringify(streamResults[0] ?? null).includes('__display'),
      串流的toolResult有圖片本身: hasImageData(streamResults[0]),
      畫面事件有圖片本身: hasImageData(toolEv),
      資料庫的結果是transcript的: JSON.stringify(inv[0]?.toolInvocation?.result ?? null).includes('__transcript'),
      資料庫的結果有圖片本身: hasImageData(inv[0]?.toolInvocation?.result),
      工具之後送給模型的請求有圖片本身: hasImageData(reqs.at(-1)?.body.messages),
      工具之後送給模型的請求有transform記號: JSON.stringify(reqs.at(-1)?.body.messages ?? null).includes('__'),
    };
    console.log('A', JSON.stringify(out.A, null, 2));

    // 同一個對話再問一句：模型看到的舊工具結果
    const events2: ChatEvent[] = [];
    const q2 = queue(events2);
    const b2 = streamReqs().length;
    q2.send(args('剛才看到什麼？', r.threadId));
    await until(() => events2.some((e) => e.type === 'finish'));
    const next = streamReqs().slice(b2).at(-1)?.body.messages;
    out.A_下一題 = {
      請求有transform記號: JSON.stringify(next ?? null).includes('__'),
      請求的工具訊息: JSON.stringify((next as { role: string }[] | undefined)?.filter((m) => m.role === 'tool' || m.role === 'user') ?? null).slice(0, 1500),
      請求有截圖的文字: JSON.stringify(next ?? null).includes('UIUIUI'),
      請求有拿掉記號: JSON.stringify(next ?? null).includes('拿掉'),
      資料庫的MastraMemory: JSON.stringify((await stored(r.threadId)).map((p) => p.toolInvocation)).slice(0, 300),
    };
    console.log('A_下一題', JSON.stringify(out.A_下一題, null, 2));
    expect(true).toBe(true);
  });

  it('B：要確認的工具，允許後執行（approveToolCall）', async () => {
    mcp.configure([serverCfg('ask')]);
    await new Promise((r) => setTimeout(r, 500));
    hooks.length = transforms.length = streamResults.length = 0;
    const events: ChatEvent[] = [];
    const q = queue(events);
    const r = q.send(args(CALL));
    await until(() => events.some((e) => e.type === 'approvalRequired'));
    const askHooks = hooks.length;
    q.respond(r.runId, { decision: 'allow' });
    await until(() => events.some((e) => e.type === 'finish'));
    const inv = await stored(r.threadId);
    out.B = {
      事件: events.map((e) => e.type),
      等確認時afterToolCall次數: askHooks,
      afterToolCall: hooks.slice(),
      對話ID: r.threadId,
      transform被呼叫: transforms.slice(),
      串流的toolResult是display的: JSON.stringify(streamResults[0] ?? null).includes('__display'),
      資料庫的結果是transcript的: JSON.stringify(inv[0]?.toolInvocation?.result ?? null).includes('__transcript'),
    };
    console.log('B', JSON.stringify(out.B, null, 2));
    expect(true).toBe(true);
  });
});
