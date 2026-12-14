// 使用者 dev 回報（2026-12-14）：改成 toModelOutput 之後 mcp-mermaid 不會畫圖了。用假 LLM 直接呼叫真的 mcp-mermaid 重現
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/80-mcp-image-resize/vitest.config.ts mermaid
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';

let llm: FakeLlm;
let svc: MastraService;
let dir: string;
const out: Record<string, unknown> = {};
beforeAll(async () => {
  llm = await startFakeLlm({ key: 'k', models: ['fake-model'] });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike80m-'));
  svc = new MastraService({ dataDir: dir });
  let ready = false;
  const mcp = new McpManager((s) => {
    out.狀態 = s.state;
    ready ||= s.state === 'connected';
  });
  svc.mcp = mcp;
  mcp.configure([
    {
      id: 'mcp-1',
      name: 'Mermaid',
      type: 'local',
      command: 'npx.cmd',
      args: ['-y', 'mcp-mermaid'],
      permissions: { generate_mermaid_diagram: 'allow' },
    },
  ]);
  for (let t = 0; t < 90_000 && !ready; t += 100) await new Promise((r) => setTimeout(r, 100));
  out.工具 = mcp.listTools('mcp-1').map((x) => x.name);
}, 120_000);
afterAll(async () => {
  svc.mcp?.configure([]);
  await llm.close();
  fs.writeFileSync(path.join('spikes/80-mcp-image-resize', 'out-mermaid.json'), JSON.stringify(out, null, 2));
});

it('mermaid', async () => {
  const events: ChatEvent[] = [];
  const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: () => ({ provider: 'x', model: 'x' }),
  });
  const call = [{ name: 'mermaid_generate_mermaid_diagram', args: { mermaid: 'graph TD; A[登入]-->B[成功]' } }];
  q.send({
    text: `TOOLCALLS ${JSON.stringify(call)}`,
    resourceId: 'me',
    llm: { kind: 'openai-compatible', providerName: 'x', model: 'fake-model', url: llm.url, apiKey: 'k', vision: true, reasoning: false },
    maxSteps: 10,
    nickname: '',
    assistantName: '',
    folders: [],
    appDataDir: dir,
    mcpServers: ['mcp-1'],
  } as AgentChatSendArgs);
  for (let i = 0; i < 1800 && !events.some((e) => e.type === 'finish'); i++) await new Promise((x) => setTimeout(x, 50));
  out.事件 = events.map((e) => e.type + (e.type === 'toolResult' ? ':' + JSON.stringify(e.result).slice(0, 300) : '') + (e.type === 'error' ? ':' + JSON.stringify(e).slice(0, 300) : ''));
  const msgs = llm.requests.filter((x) => x.body.stream).at(-1)?.body.messages as { role: string; content: unknown }[];
  out.最後的請求 = msgs.slice(-3).map((m) => [m.role, JSON.stringify(m.content).slice(0, 300)]);
  expect(true).toBe(true);
}, 120_000);
