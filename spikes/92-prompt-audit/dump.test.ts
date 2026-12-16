// 技術驗證 92：整體提示詞有沒有互相衝突（使用者 2026-12-16）。
// 用 App 的流程（MastraService＋ChatQueue、McpManager 連 playwright、兩個 Skill、一個授權資料夾、打 / 指定 Skill）組出真正要送的請求，
// 在 fetch 攔下來存檔後直接丟錯：**不會送到模型伺服器**（共用的 gemma 不受影響）。
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/92-prompt-audit/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';

const DIR = 'spikes/92-prompt-audit';
const captured: unknown[] = [];
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (u.includes('/chat/completions')) {
    captured.push(JSON.parse(String(init?.body ?? '{}')));
    throw new Error('spike92：請求已攔下，不送出');
  }
  return origFetch(input, init);
}) as typeof fetch;

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike92-'));
let mgr: McpManager | undefined;
afterAll(async () => {
  await mgr?.closeAll();
});

it('組出真正的請求（不送出）', async () => {
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = path.join(root, 'tmp', 'mcp');
  mgr.configure([
    { id: 'pw', name: 'playwright', type: 'local', command: 'npx', args: ['@playwright/mcp@latest'], permissions: { '*': 'allow' } } as McpServerConfig,
  ]);
  await mgr.toolsFor(['pw'], { signal: new AbortController().signal } as never, 'p');
  const skills = [
    ['skill-2beb', '會議紀錄整理', '使用者要把會議內容整理成會議紀錄時使用'],
    ['skill-2df9', '網路資訊整理', '上網搜尋或打開指定網頁，把資訊整理成正式報告，每則摘要附上來源網址'],
  ].map(([id, name, desc]) => {
    const d = path.join(root, 'skills', id!);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: ${id}\ndescription: ${JSON.stringify(desc)}\nmetadata: ${JSON.stringify({ displayName: name })}\n---\n\n# ${name}\n做法。\n`);
    return d;
  });
  const folder = path.join(root, 'private');
  fs.mkdirSync(folder);
  const svc = new MastraService({ dataDir: root });
  svc.mcp = mgr;
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const llm: LlmConfig = { kind: 'openai-compatible', providerName: 'spike', model: 'gemma', url: 'http://127.0.0.1:9/v1', apiKey: 'x', vision: true, reasoning: true };
  const r = queue.send({
    text: '幫我整理今天的科技新聞',
    resourceId: 'p',
    llm,
    maxSteps: 4,
    nickname: '子航',
    assistantName: '',
    folders: [folder],
    appDataDir: root,
    mcpServers: ['pw'],
    skills,
    skill: { id: 'skill-2df9', name: '網路資訊整理' },
  } as AgentChatSendArgs);
  for (let i = 0; i < 400 && !events.some((e) => e.runId === r.runId && e.type === 'finish') && !captured.length; i++)
    await new Promise((x) => setTimeout(x, 50));
  queue.stop(r.runId);
  if (!captured.length) throw new Error('沒有攔到請求');
  const req = captured[0] as { messages: { role: string; content: unknown }[]; tools?: { function: { name: string; description?: string; parameters?: unknown } }[] };
  fs.mkdirSync(path.join(DIR, 'data'), { recursive: true });
  fs.writeFileSync(path.join(DIR, 'data', 'request.json'), JSON.stringify(req, null, 2));
  // 好讀的版本：每則訊息、每個工具的說明（含參數說明）
  const text = (c: unknown) => (typeof c === 'string' ? c : JSON.stringify(c));
  const out: string[] = [];
  for (const m of req.messages) out.push(`===== 訊息 ${m.role} =====\n${text(m.content)}`);
  const params = (p: unknown, pre = ''): string[] => {
    const o = p as { properties?: Record<string, { description?: string; properties?: unknown; items?: unknown }> };
    return Object.entries(o?.properties ?? {}).flatMap(([k, v]) => [
      `    ${pre}${k}: ${v.description ?? ''}`,
      ...params(v, `${pre}${k}.`),
      ...params((v.items as unknown) ?? {}, `${pre}${k}[].`),
    ]);
  };
  for (const t of req.tools ?? []) {
    if (t.function.name.startsWith('playwright_')) continue;
    out.push(`===== 工具 ${t.function.name} =====\n${t.function.description ?? ''}\n${params(t.function.parameters).join('\n')}`);
  }
  out.push(`===== playwright 工具 ${(req.tools ?? []).filter((t) => t.function.name.startsWith('playwright_')).length} 個（外部，不列）`);
  fs.writeFileSync(path.join(DIR, 'data', 'prompt.txt'), out.join('\n\n'));
  console.log('訊息', req.messages.length, '工具', req.tools?.length);
});
