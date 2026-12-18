// 技術驗證 103：打 / 選任務來跑，模型會不會照任務的指令做，還是跑去「建立任務」
// 起因（2026-12-17 使用者 dev）：打 / 選任務「測試」（指令「現在幾點」），gemma 先叫不存在的 taskCreate、再叫 createTask，跳出建立任務的卡。
// App 這時附給模型的一句是「使用者這次執行任務「測試」，照這段指令做：\n現在幾點」，提問是「執行「測試」」；那個個人檔案深度思考關著。
// 走 App 真的流程（MastraService＋McpManager＋ChatQueue），只開 playwright（跟使用者一樣），每次新的對話，深度思考關。
// LINE 有給就只在這個驗證裡把那一句的前半換掉（App 程式不改）
// 執行：PowerShell，專案根目錄 $env:LINE='A'; npx.cmd vitest run -c spikes/103-task-card-wording/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';
import type { ModelCallTiming } from '../../packages/core/src/model.js';


const DIR = 'spikes/103-task-card-wording';
const LINE = String(process.env.LINE ?? 'A');
const TIMES = Number(process.env.TIMES ?? 5);
const PROFILE = 'p';
const CARD = { id: 'task-1', name: String(process.env.TASK_NAME ?? '測試'), prompt: String(process.env.TASK_PROMPT ?? '現在幾點') };
const NOW = `使用者這次執行任務「${CARD.name}」，照這段指令做：`;
/** 那一句的前半：A 照 App；其他是候選 */
const LINES: Record<string, string> = {
  A: NOW,
  B: '使用者這次要你照這段指令做：',
  C: `「${CARD.name}」是已經存好的任務，使用者現在要執行它，照它的指令做（不是要建立任務）：`,
  D: `使用者說的「執行「${CARD.name}」」就是要你做下面這件事（不用找或建立任務）：`,
  E: '（不附這一句：指令本身當提問）',
};
if (!LINES[LINE]) throw new Error('LINE 要是 A～E');
let swapped = 0;
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  if (typeof init?.body === 'string' && init.body.includes(NOW)) {
    swapped++;
    if (LINE !== 'A') init = { ...init, body: init.body.replace(NOW, LINES[LINE]!) };
  }
  return origFetch(input, init);
}) as typeof fetch;

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf('=');
      return [l.slice(0, i), l.slice(i + 1).trim().replace(/^"|"$/g, '')];
    }),
);
let url = String(env.MODEL_URL ?? '').replace(/\/+$/, '');
if (!/\/v1$/.test(url)) url += '/v1';
const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: String(env.MODEL_ID).replace(/^[^/]+\//, ''),
  url,
  apiKey: String(env.API_KEY),
  vision: true,
  // 深度思考關著（使用者出問題的那個個人檔案）
  reasoning: false,
});

let mgr: McpManager;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike103-'));

beforeAll(async () => {
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = path.join(root, 'tmp', 'mcp');
  // 跟使用者裝的一樣（權限預設「詢問」）；多 --headless 只是不要在桌面上跳瀏覽器視窗，工具清單一樣
  mgr.configure([
    {
      id: 'pw',
      name: 'playwright',
      type: 'local',
      command: 'npx',
      args: ['@playwright/mcp@latest', '--headless'],
      permissions: {},
    } as McpServerConfig,
  ]);
  const tools = await mgr.toolsFor(['pw'], { signal: new AbortController().signal } as never, PROFILE);
  console.log('MCP 工具', Object.keys(tools).length);
  if (!Object.keys(tools).length) throw new Error('playwright 沒連上');
});
afterAll(async () => {
  await mgr?.closeAll();
});

async function askOnce() {
  const dataDir = fs.mkdtempSync(path.join(root, 'data-'));
  const folder = path.join(dataDir, '測試A');
  fs.mkdirSync(path.join(folder, '甲'), { recursive: true });
  fs.writeFileSync(path.join(folder, '筆記.txt'), '買牛奶\n');
  const svc = new MastraService({ dataDir });
  svc.mcp = mgr;
  const timings: ModelCallTiming[] = [];
  svc.onModelCall = (t) => timings.push(t);
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
  });
  const send = async (text: string, extra: Partial<AgentChatSendArgs>, threadId?: string) => {
    timings.length = 0;
    const r = queue.send({
      text,
      resourceId: PROFILE,
      llm: llm(),
      maxSteps: 8,
      nickname: '小明',
      assistantName: '',
      folders: [folder],
      appDataDir: dataDir,
      mcpServers: ['pw'],
      ...extra,
      ...(threadId ? { threadId } : {}),
    } as AgentChatSendArgs);
    const mine = () => events.filter((e) => e.runId === r.runId);
    const answered = new Set<string>();
    for (let i = 0; i < 1800 && !mine().some((e) => e.type === 'finish'); i++) {
      for (const e of mine())
        if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
          answered.add(e.toolCallId);
          // 建立任務的卡：按取消（只看它有沒有跳出來）
          queue.respond(r.runId, { decision: 'deny' });
        }
      await new Promise((x) => setTimeout(x, 100));
    }
    if (!mine().some((e) => e.type === 'finish')) queue.stop(r.runId);
    const ev = mine();
    return {
      threadId: r.threadId,
      calls: ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : [])),
      answer: ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join(''),
    };
  };
  // HISTORY=1：同一個對話前面先聊過（使用者那次前面查過天氣、說過「記住，要關閉瀏覽器」；這裡不上網，換成不用工具的兩句）
  let threadId: string | undefined;
  if (process.env.HISTORY === '1') {
    threadId = (await send('台北 101 有幾層樓？一句話回答', {})).threadId;
    await send('記住，回答要簡短', {}, threadId);
  }
  // E：不另外附那一句，任務的指令本身就是提問（設定頁「馬上執行一次」、時間到的任務本來就是這樣送）
  if (LINE === 'E') return send(CARD.prompt, {}, threadId);
  return send(`執行「${CARD.name}」`, { taskCard: CARD }, threadId);
}

it(`打 / 選任務會不會照做（${LINE}：${LINES[LINE]}）`, async () => {
  const rows: Record<string, unknown>[] = [];
  for (let n = 1; n <= TIMES; n++) {
    const a = await askOnce();
    const row = {
      次: n,
      想建立任務: a.calls.some((c) => /task/i.test(c)),
      工具: a.calls.join(' → ') || '（沒有）',
      回答開頭: a.answer.slice(0, 100),
      那句有送出: swapped > 0,
      指令: CARD.prompt,
    };
    rows.push(row);
    console.log('FINAL', JSON.stringify(row));
    fs.writeFileSync(`${DIR}/out-${LINE}${process.env.HISTORY === '1' ? '-聊過' : ''}${process.env.TASK_NAME ? `-${process.env.TASK_NAME}` : ''}.json`, `${JSON.stringify({ 那句: LINES[LINE], 每次: rows }, null, 2)}\n`);
  }
});
