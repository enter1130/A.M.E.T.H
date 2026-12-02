// MCP 工具回傳大段文字＋截圖時，送給 LLM 的請求要整理過（2026-11-27，windows-mcp 的 Snapshot 讓對話整個壞掉）
// 真的 Mastra＋假 MCP 伺服器＋假 LLM：確認 Mastra 裡的工具結果真的經過 tool-output.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { ChatQueue } from './chat-queue.js';
import { MastraService } from './mastra-service.js';
import { McpManager } from './mcp.js';

const KEY = 'corp-key-ZX81';
let llm: FakeLlm;
let svc: MastraService;
let dir: string;

beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY, models: ['fake-model'] });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-out-'));
  svc = new MastraService({ dataDir: dir });
  let ready = false;
  svc.mcp = new McpManager((s) => (ready ||= s.state === 'connected'));
  svc.mcp.configure([
    {
      id: 'mcp-1',
      name: 'Fake',
      type: 'local',
      command: process.execPath,
      args: [path.join(import.meta.dirname, 'testing', 'fake-mcp-server.ts')],
      env: { FAKE_SNAPSHOT: '1' },
      permissions: { snapshot: 'allow' },
    },
  ]);
  for (let t = 0; t < 20_000 && !ready; t += 50) await new Promise((r) => setTimeout(r, 50));
}, 30_000);
afterAll(async () => {
  svc.mcp?.configure([]);
  await llm.close();
});

const cfg = (vision: boolean): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: '假伺服器',
  model: 'fake-model',
  url: llm.url,
  apiKey: KEY,
  vision,
  reasoning: false,
});
async function send(text: string, vision: boolean, threadId?: string) {
  const events: ChatEvent[] = [];
  const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: () => ({ provider: 'x', model: 'x' }),
  });
  const r = q.send({
    text,
    resourceId: 'me',
    llm: cfg(vision),
    maxSteps: 10,
    nickname: '小明',
    assistantName: '',
    folders: [],
    appDataDir: dir,
    mcpServers: ['mcp-1'],
    ...(threadId ? { threadId } : {}),
  } as AgentChatSendArgs);
  for (let i = 0; i < 600 && !events.some((e) => e.type === 'finish'); i++) await new Promise((x) => setTimeout(x, 50));
  return { ...r, events };
}
type Msg = { role: string; content: unknown };
const lastMessages = () => llm.requests.filter((x) => x.body.stream).at(-1)!.body.messages as Msg[];
const SNAP = `TOOLCALLS ${JSON.stringify([{ name: 'fake_snapshot', args: {} }])}`;

describe('MCP 的大段文字和截圖（tool-output.ts）', { timeout: 60_000 }, () => {
  let threadId = '';

  it('看圖片關掉：工具結果只送截斷後的文字，截圖不送；回答正常結束', async () => {
    const r = await send(SNAP, false);
    threadId = r.threadId;
    expect(r.events.find((e) => e.type === 'error')).toBeUndefined();
    const tool = lastMessages().find((m) => m.role === 'tool')!;
    const s = String(tool.content);
    expect(s).toContain('原本 30,000 字');
    expect(s).toContain('目前的模型沒有開啟看圖片');
    expect(JSON.stringify(lastMessages())).not.toContain('AAAAAAAAAA');
    expect(JSON.stringify(lastMessages()).length).toBeLessThan(40_000);
  });

  it('同一個對話再問：舊的工具結果一樣整理過（已經壞掉的對話會恢復）', async () => {
    await send('剛才看到什麼？', false, threadId);
    const all = JSON.stringify(lastMessages());
    expect(all).not.toContain('AAAAAAAAAA');
    expect(all.length).toBeLessThan(40_000);
  });

  it('看圖片打開：截圖用使用者訊息附上（image_url），不是塞在工具結果的文字裡', async () => {
    await send(SNAP, true);
    const msgs = lastMessages();
    const tool = msgs.findLast((m) => m.role === 'tool')!;
    expect(String(tool.content)).toContain('放在下一則訊息');
    expect(String(tool.content)).not.toContain('AAAAAAAAAA');
    const after = msgs[msgs.indexOf(tool) + 1]!;
    expect(after.role).toBe('user');
    expect(JSON.stringify(after.content)).toContain('image_url');
  });
});
