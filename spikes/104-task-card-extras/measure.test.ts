// 技術驗證 104：打 / 選任務時「有補充的話、有附件、有指定 Skill」，指令本身當提問（103 的 E）模型會不會照做
// 起因：103 只驗證了「沒有補充」的情況。要把打 / 選任務和「馬上執行一次」合成同一種送法，得先知道這三種組合怎麼送才會照做。
// 走 App 真的流程（MastraService＋McpManager＋ChatQueue），只開 playwright，深度思考關，同一個對話前面先聊過兩句（103 出錯的情況）。
// 兩種送法：
//   A  照 App 現在：提問是補充的話（沒寫就「執行「名稱」」），指令附在旁邊（taskCard）
//   E  指令本身當提問，補充的話接在後面（換行）；不附 taskCard
//   E2 同 E，補充的話前面加「補充：」（只有「補充」那一種情況跑）
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/104-task-card-extras/vitest.config.ts
//   只跑一部分：$env:ONLY='補充:E'
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig, McpServerConfig } from '@projecta/shared';
import { attachmentsDir } from '@projecta/shared/node';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';
import { McpManager } from '../../packages/core/src/mcp.js';

const DIR = 'spikes/104-task-card-extras';
const TIMES = Number(process.env.TIMES ?? 5);
const ONLY = process.env.ONLY;
const PROFILE = 'p';

const SKILL = { id: 'three-points', name: '三點摘要' };
const NOTE = '會議紀錄：阿里山專案的預算定為 87 萬元，由林經理負責，下週三前交出時程表。茶葉包裝改用牛皮紙。';

interface Case {
  name: string;
  prompt: string;
  extra?: string;
  attach?: boolean;
  skill?: boolean;
  /** 照做了沒 */
  ok: (answer: string, calls: string[]) => boolean;
}
const cjk = (s: string) => (s.match(/[一-鿿]/g) ?? []).length;
const CASES: Record<string, Case> = {
  // 指令＋補充的話：要回答時間，而且照補充的用英文
  補充: {
    name: '測試',
    prompt: '現在幾點',
    extra: '用英文回答',
    ok: (a) => /\d{1,2}:\d{2}/.test(a) && cjk(a) < 5,
  },
  // 指令＋附件（沒有補充的話）：要整理附件的內容
  附件: {
    name: '整理重點',
    prompt: '把附件整理成三點重點',
    attach: true,
    ok: (a) => /87/.test(a) && /阿里山/.test(a),
  },
  // 指令＋任務指定的 Skill：要啟用 Skill、照它的做法回答指令
  Skill: {
    name: '週報',
    prompt: '介紹台北 101',
    skill: true,
    ok: (a, calls) => calls.includes('skill') && /報告完畢/.test(a) && /101/.test(a),
  },
  // 任務只選 Skill、沒寫指令（App 送的指令是「請照指定的 Skill 做」），再加補充的話
  Skill補充: {
    name: '週報',
    prompt: '請照指定的 Skill 做',
    extra: '主題是台北 101',
    skill: true,
    ok: (a, calls) => calls.includes('skill') && /報告完畢/.test(a) && /101/.test(a),
  },
};
const WAYS: Record<string, string[]> = {
  補充: ['A', 'E', 'E2'],
  附件: ['A', 'E'],
  Skill: ['A', 'E'],
  Skill補充: ['A', 'E'],
};

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => {
      const i = l.indexOf('=');
      return [
        l.slice(0, i),
        l
          .slice(i + 1)
          .trim()
          .replace(/^"|"$/g, ''),
      ];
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
  reasoning: false,
});

let mgr: McpManager;
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike104-'));

beforeAll(async () => {
  mgr = new McpManager(() => {}, { save: async () => {}, open: async () => {} });
  mgr.workDir = path.join(root, 'tmp', 'mcp');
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
  if (!Object.keys(tools).length) throw new Error('playwright 沒連上');
});
afterAll(async () => {
  await mgr?.closeAll();
});

async function askOnce(c: Case, way: string) {
  const dataDir = fs.mkdtempSync(path.join(root, 'data-'));
  const folder = path.join(dataDir, '測試A');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(path.join(folder, '筆記.txt'), '買牛奶\n');
  const skillDir = path.join(dataDir, 'skills', SKILL.id);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    `---\nname: ${SKILL.id}\ndescription: "把內容整理成三點"\nmetadata: ${JSON.stringify({ displayName: SKILL.name })}\n---\n\n# ${SKILL.name}\n把內容整理成剛好三點，每一點開頭寫【重點】。最後另外加一行「以上，報告完畢」。\n`,
  );
  const svc = new MastraService({ dataDir });
  svc.mcp = mgr;
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (x) => ({ provider: x.llm.providerName, model: x.llm.model }),
  });
  const send = async (text: string, extra: Partial<AgentChatSendArgs>, threadId?: string) => {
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
      // Skill 只在「Skill」那種情況啟用（其他情況啟用的話，模型會自己拿它來整理附件，看不出是不是照指令）
      ...(c.skill ? { skills: [skillDir] } : {}),
      ...extra,
      ...(threadId ? { threadId } : {}),
    } as AgentChatSendArgs);
    const mine = () => events.filter((e) => e.runId === r.runId);
    const answered = new Set<string>();
    for (let i = 0; i < 1800 && !mine().some((e) => e.type === 'finish'); i++) {
      for (const e of mine())
        if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
          answered.add(e.toolCallId);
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
  // 同一個對話前面先聊過兩句（跟 103 一樣）
  const threadId = (await send('台北車站在哪一區？一句話回答', {})).threadId;
  await send('好，謝謝', {}, threadId);

  const more: Partial<AgentChatSendArgs> = {};
  if (c.attach) {
    const dir = attachmentsDir(dataDir, threadId);
    fs.mkdirSync(dir, { recursive: true });
    const file = '會議紀錄.txt';
    fs.writeFileSync(path.join(dir, file), NOTE);
    more.attachments = [{ path: path.join(dir, file), name: file, kind: 'text', file }];
  }
  if (c.skill) more.skill = SKILL;

  if (way === 'A') {
    const taskCard = { id: 'task-1', name: c.name, prompt: c.prompt };
    return send(c.extra ?? `執行「${c.name}」`, { ...more, taskCard }, threadId);
  }
  const text = c.extra ? `${c.prompt}\n${way === 'E2' ? '補充：' : ''}${c.extra}` : c.prompt;
  return send(text, more, threadId);
}

for (const [key, c] of Object.entries(CASES))
  for (const way of WAYS[key]!) {
    if (ONLY && ONLY !== `${key}:${way}`) continue;
    it(`${key}（${way}）`, async () => {
      const rows: Record<string, unknown>[] = [];
      for (let n = 1; n <= TIMES; n++) {
        const a = await askOnce(c, way);
        const row = {
          次: n,
          照做: c.ok(a.answer, a.calls),
          工具: a.calls.join(' → ') || '（沒有）',
          回答: a.answer.slice(0, 300),
        };
        rows.push(row);
        console.log('FINAL', key, way, JSON.stringify(row));
        fs.writeFileSync(`${DIR}/out-${key}-${way}.json`, `${JSON.stringify({ 情況: c, 每次: rows }, null, 2)}\n`);
      }
    });
  }
