// MCP 遠端工作（Tasks，SEP-2663，09 §15）：真的 Mastra＋打開 Tasks 的假 MCP 伺服器＋假 LLM
// 2026-11-30 使用者回報：rba 的比對先回「執行中」，模型結束回答還說會通知；改成 Mastra 等工作做完、同一次回答拿到結果
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';
import { ChatQueue } from './chat-queue.js';
import { MastraService } from './mastra-service.js';
import { McpManager } from './mcp.js';

const KEY = 'corp-key-TK42';
let llm: FakeLlm;
const dirs: string[] = [];

beforeAll(async () => {
  llm = await startFakeLlm({ key: KEY, models: ['fake-model'] });
});
afterAll(async () => {
  await llm.close();
});

/** 一個 Agent（MastraService）連著假的 rba 伺服器；slowMs 工作時間、maxWaitMs 最多等多久 */
async function service(slowMs: number, maxWaitMs?: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-tasks-'));
  dirs.push(dir);
  const svc = new MastraService({ dataDir: dir });
  let ready = false;
  svc.mcp = new McpManager((s) => (ready ||= s.state === 'connected'), undefined, maxWaitMs);
  svc.mcp.configure([
    {
      id: 'mcp-1',
      name: 'rba',
      type: 'local',
      command: process.execPath,
      args: [path.join(import.meta.dirname, 'testing', 'fake-tasks-mcp-server.ts')],
      env: { SLOW_MS: String(slowMs) },
      permissions: { slow_compare: 'allow' },
    },
  ]);
  for (let t = 0; t < 20_000 && !ready; t += 50) await new Promise((r) => setTimeout(r, 50));
  return svc;
}

const cfg: LlmConfig = {
  kind: 'openai-compatible',
  providerName: '假伺服器',
  model: 'fake-model',
  url: '',
  apiKey: KEY,
  vision: false,
  reasoning: false,
};
async function send(svc: MastraService) {
  const events: ChatEvent[] = [];
  const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: () => ({ provider: 'x', model: 'x' }),
  });
  q.send({
    text: `TOOLCALLS ${JSON.stringify([{ name: 'rba_slow_compare', args: { n: 149 } }])}`,
    resourceId: 'me',
    llm: { ...cfg, url: llm.url },
    maxSteps: 5,
    nickname: '',
    assistantName: '',
    folders: [],
    appDataDir: os.tmpdir(),
    mcpServers: ['mcp-1'],
  } as AgentChatSendArgs);
  for (let i = 0; i < 600 && !events.some((e) => e.type === 'finish'); i++) await new Promise((x) => setTimeout(x, 50));
  return events;
}

describe('MCP 遠端工作（Tasks）', { timeout: 60_000 }, () => {
  it('伺服器把工具呼叫變成工作：同一次回答就拿到最終結果，中間有「工具進度」事件', async () => {
    const svc = await service(1500);
    try {
      const ev = await send(svc);
      const progress = ev
        .filter((e) => e.type === 'toolProgress')
        .map((e) => (e.type === 'toolProgress' ? e.status : ''));
      expect(progress).toContain('working');
      expect(progress.at(-1)).toBe('completed');
      const result = ev.find((e) => e.type === 'toolResult');
      expect(JSON.stringify(result)).toContain('測試工作完成：處理了 149 筆');
      const text = ev.map((e) => (e.type === 'text' ? e.text : '')).join('');
      expect(text).toContain('測試工作完成');
      expect(ev.at(-1)).toMatchObject({ type: 'finish' });
    } finally {
      svc.mcp?.configure([]);
    }
  });

  it('等太久：取消遠端工作，工具結果是中文的說明（不是英文的錯誤）', async () => {
    const svc = await service(5000, 800);
    try {
      const ev = await send(svc);
      const result = JSON.stringify(ev.find((e) => e.type === 'toolResult') ?? '');
      expect(result).toContain('工作超過 1 秒沒完成，已取消');
      expect(result).not.toContain('Gave up');
      expect(result).not.toContain('測試工作完成');
    } finally {
      svc.mcp?.configure([]);
    }
  });
});

afterAll(() => {
  // 資料庫檔案在 Windows 可能還開著：刪不掉就留給系統清
  for (const d of dirs)
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch {
      /* 留給系統清 */
    }
});
