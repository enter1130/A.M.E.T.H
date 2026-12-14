// MCP 工具回傳大段文字＋截圖時，送給 LLM 的請求要整理過（2026-11-27，windows-mcp 的 Snapshot 讓對話整個壞掉）
// 真的 Mastra＋假 MCP 伺服器＋假 LLM：確認 Mastra 裡的工具結果真的經過 tool-output.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { ChatQueue } from './chat-queue.js';
import { MastraService } from './mastra-service.js';
import { McpManager } from './mcp.js';
import { IMAGE_DATA_MAX } from './tool-output.js';

const KEY = 'corp-key-ZX81';
let llm: FakeLlm;
let svc: MastraService;
let dir: string;

const server: McpServerConfig = {
  id: 'mcp-1',
  name: 'Fake',
  type: 'local',
  command: process.execPath,
  args: [path.join(import.meta.dirname, 'testing', 'fake-mcp-server.ts')],
  env: { FAKE_SNAPSHOT: '1' },
  permissions: { snapshot: 'allow', bigshot: 'allow' },
};
beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY, models: ['fake-model'] });
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-out-'));
  svc = new MastraService({ dataDir: dir });
  let ready = false;
  svc.mcp = new McpManager((s) => (ready ||= s.state === 'connected'));
  svc.mcp.configure([server]);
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
const sendArgs = (text: string, vision: boolean, threadId?: string) =>
  ({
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
  }) as AgentChatSendArgs;
async function send(text: string, vision: boolean, threadId?: string) {
  const events: ChatEvent[] = [];
  const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: () => ({ provider: 'x', model: 'x' }),
  });
  const r = q.send(sendArgs(text, vision, threadId));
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
  it('MCP 的圖片：工具做完就存進附件資料夾（afterToolCall，技術驗證 81）；重讀對話只帶網址、不寫檔、不送圖片本身（UI-20）', async () => {
    const r = await send(SNAP, true);
    const id = (r.events.find((e) => e.type === 'toolCall') as { toolCallId: string }).toolCallId;
    const name = `tool-${id}-1.png`;
    const file = path.join(dir, 'attachments', r.threadId, name);
    expect(fs.readFileSync(file).subarray(0, 4).toString('hex')).toBe('89504e47');
    // 重讀對話：檔案拿掉了也不會再寫回去（只讀），一樣帶檔名和網址
    fs.rmSync(file);
    const t = (await svc.getThread(r.threadId, 'me')).flatMap((m) => m.parts ?? []).find((p) => p.type === 'tool')!;
    if (t.type !== 'tool') throw new Error('沒有工具那一步');
    expect(t.images).toEqual([
      expect.objectContaining({ kind: 'image', file: name, url: expect.stringContaining(r.threadId) }),
    ]);
    expect(fs.existsSync(file)).toBe(false);
    expect(JSON.stringify(t)).not.toContain('AAAAAAAAAA');
  });

  it('要確認的工具：允許後做完（approveToolCall），圖一樣存進附件資料夾', async () => {
    const perm = (p: 'allow' | 'ask') =>
      svc.mcp!.configure([{ ...server, permissions: { snapshot: p, bigshot: 'allow' } }]);
    perm('ask');
    try {
      const events: ChatEvent[] = [];
      const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
        runner: svc.runner,
        resumer: svc.resumer,
        describe: () => ({ provider: 'x', model: 'x' }),
      });
      const r = q.send(sendArgs(SNAP, true));
      for (let i = 0; i < 400 && !events.some((e) => e.type === 'approvalRequired'); i++)
        await new Promise((x) => setTimeout(x, 50));
      const id = (events.find((e) => e.type === 'toolCall') as { toolCallId: string }).toolCallId;
      const file = path.join(dir, 'attachments', r.threadId, `tool-${id}-1.png`);
      expect(fs.existsSync(file)).toBe(false);
      q.respond(r.runId, { decision: 'allow' });
      for (let i = 0; i < 600 && !events.some((e) => e.type === 'finish'); i++)
        await new Promise((x) => setTimeout(x, 50));
      expect(fs.readFileSync(file).subarray(0, 4).toString('hex')).toBe('89504e47');
    } finally {
      perm('allow');
    }
  });
});

describe('超過 5 MB 的圖先縮小再給模型看（技術驗證 80）', { timeout: 60_000 }, () => {
  const BIG = `TOOLCALLS ${JSON.stringify([{ name: 'fake_bigshot', args: {} }])}`;
  // 假的縮小（Main 的 nativeImage 在 vitest 裡沒有，selftest 3b-5 測真的）：換成一張 1×1 PNG
  const SMALL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const toolStep = async (threadId: string) =>
    (await svc.getThread(threadId, 'me')).flatMap((m) => m.parts ?? []).find((p) => p.type === 'tool');

  it('縮一次就存起來：工具之後那一步送縮過的圖；同一個對話再問不再縮；資料庫和畫面還是原圖', async () => {
    const asked: number[] = [];
    svc.mcp!.shrinkImage = async (data) => (asked.push(data.length), { data: SMALL, mediaType: 'image/png' });
    const r = await send(BIG, true);
    expect(r.events.find((e) => e.type === 'error')).toBeUndefined();
    const step2 = JSON.stringify(lastMessages());
    expect(asked).toHaveLength(1);
    expect(asked[0]).toBeGreaterThan(IMAGE_DATA_MAX);
    expect(step2).toContain(SMALL);
    expect(step2).not.toContain('太大');
    expect(step2).not.toContain('AAAAAAAAAA');
    await send('剛才看到什麼？', true, r.threadId);
    expect(asked).toHaveLength(1);
    const t = await toolStep(r.threadId);
    if (t?.type !== 'tool') throw new Error('沒有工具那一步');
    const file = path.join(dir, 'attachments', r.threadId, `tool-${t.toolCallId}-1.png`);
    expect(t.images?.[0]?.file).toBe(path.basename(file));
    expect(fs.statSync(file).size).toBeGreaterThan(5_500_000);
  });

  it('縮不了（Main 沒回應）：工具照樣成功，圖片照原本的規則不送、告訴模型太大', async () => {
    svc.mcp!.shrinkImage = async () => {
      throw new Error('Agent 沒有回應');
    };
    const r = await send(BIG, true);
    expect(r.events.find((e) => e.type === 'error')).toBeUndefined();
    const tool = lastMessages().findLast((m) => m.role === 'tool')!;
    expect(String(tool.content)).toContain('很大的截圖');
    expect(String(tool.content)).toContain('有 1 張圖片太大，沒有送出');
    svc.mcp!.shrinkImage = undefined;
  });
});
