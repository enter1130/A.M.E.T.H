// 技術驗證 47：Mastra 原生的 askUserTool（ask_user）放進 App 會怎樣（2026-12-08）
// 起因：使用者要 Skill 的欄位「送出後才在對話裡問」，而且要原生做法；Mastra 1.86 內建 askUserTool（suspend / resumeStream），
// 原生的 SKILL.md 沒有輸入欄位（App 自己加的 metadata.fields）
// 跟 App 一樣：MastraService＋ChatQueue（指示、記憶、Workspace、內建工具、Skill 路徑）；測試裡把 ask_user 加進內建工具（App 程式不改）
// F 假模型（不連網）：F1 叫 ask_user → App 現在怎麼顯示（事件、suspendedRuns）；F2 照 App 現在的回覆（物件）接回 → 模型拿到什麼；
//   F3 用文字接回（原生格式）→ 模型拿到什麼；F4 App 重開（新的 MastraService、同一個資料夾）→ 還列得到嗎
// G gemma（共用伺服器，流量小：每組 3 次，跳出 ask_user 就停）：G1 用 / 指定 Skill（做法第 1 步「先確認日期和主題」），
//   G2 沒有 Skill、模糊的要求；看 gemma 會不會自己叫 ask_user，還是直接用文字問
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/47-ask-user/vitest.config.ts，結果在 out.json
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { startFakeLlm, type FakeLlm } from '@projecta/shared/node';

vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  const { askUserTool } = await import('@mastra/core/tools');
  return { ...m, createSkillTools: (env: never) => ({ ...m.createSkillTools(env), ask_user: askUserTool }) };
});
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/47-ask-user';
const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync(`${DIR}/out.json`, JSON.stringify(out, null, 2)));

let fake: FakeLlm;
let dataDir: string;
let skillDir: string;
beforeAll(async () => {
  fake = await startFakeLlm({ models: ['fake-model'] });
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike47-'));
  skillDir = path.join(dataDir, 'skills', 'skill-ab12');
  fs.mkdirSync(skillDir, { recursive: true });
  // 使用者 2026-12-08 請助理做的 Skill（照 App 存的格式，沒有欄位）
  fs.writeFileSync(
    path.join(skillDir, 'SKILL.md'),
    '---\nname: skill-ab12\ndescription: "當你需要快速掌握特定日期的行程，並同步查看相關主題的最新郵件動態時。"\nmetadata: {"displayName":"查詢行程與郵件"}\n---\n\n' +
      '1. 確認使用者想要查詢的「日期」以及郵件的「關鍵字/主題」。\n2. 使用 Google Calendar 工具查詢該日期的所有行程。\n3. 使用 Gmail 工具以該主題進行搜尋，找出近期的相關郵件。\n4. 將行程與郵件摘要彙整成一份結構清晰的報告回報給使用者。\n',
  );
});
afterAll(async () => fake?.close());

const fakeLlm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'fake',
  model: 'fake-model',
  url: fake.url,
  vision: false,
  reasoning: false,
});

const base = (llm: LlmConfig, text: string, extra: Partial<AgentChatSendArgs> = {}) =>
  ({
    text,
    resourceId: 'work',
    llm,
    maxSteps: 20,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: dataDir,
    mcpServers: [],
    ...extra,
  }) as AgentChatSendArgs;

function makeQueue(svc: MastraService, events: ChatEvent[]) {
  return new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
}
const wait = async (events: ChatEvent[], runId: string, until: (e: ChatEvent) => boolean, ms = 120_000) => {
  for (let i = 0; i < ms / 50 && !events.some((e) => e.runId === runId && until(e)); i++)
    await new Promise((x) => setTimeout(x, 50));
};
const brief = (e: ChatEvent) => {
  const { runId: _r, seq: _s, threadId: _t, ...rest } = e as unknown as Record<string, unknown>;
  return rest;
};

const ASK = JSON.stringify([
  { name: 'ask_user', args: { question: '要查哪一天？', options: [{ label: '今天' }, { label: '明天', recommended: true }] } },
]);

describe('F 假模型', () => {
  it('F1～F4', { timeout: 120_000 }, async () => {
    // F1、F2：App 現在的回覆（物件）
    const svc = new MastraService({ dataDir });
    const ev: ChatEvent[] = [];
    const q = makeQueue(svc, ev);
    const r = q.send(base(fakeLlm(), `TOOLCALLS ${ASK}`));
    await wait(ev, r.runId, (e) => e.type === 'approvalRequired' || e.type === 'finish');
    out.F1_事件 = ev.filter((e) => e.runId === r.runId).map(brief);
    out.F1_suspendedRuns = await svc.suspendedRuns();
    const appr = ev.find((e) => e.runId === r.runId && e.type === 'approvalRequired') as { toolCallId: string } | undefined;
    if (appr) {
      q.respond(r.runId, { decision: 'allow', content: '明天' } as never);
      await wait(ev, r.runId, (e) => e.type === 'finish');
      out.F2_接回後事件_物件 = ev.filter((e) => e.runId === r.runId).slice(-6).map(brief);
    }

    // F3：用文字接回（原生格式）
    const ev3: ChatEvent[] = [];
    const q3 = makeQueue(svc, ev3);
    const r3 = q3.send(base(fakeLlm(), `TOOLCALLS ${ASK}`));
    await wait(ev3, r3.runId, (e) => e.type === 'approvalRequired' || e.type === 'finish');
    if (ev3.some((e) => e.runId === r3.runId && e.type === 'approvalRequired')) {
      try {
        q3.respond(r3.runId, '明天' as never);
        await wait(ev3, r3.runId, (e) => e.type === 'finish');
        out.F3_接回後事件_文字 = ev3.filter((e) => e.runId === r3.runId).slice(-6).map(brief);
      } catch (e) {
        out.F3_錯誤 = String(e);
      }
    }

    // F4：App 重開（新的 MastraService、同一個資料夾）
    const ev4: ChatEvent[] = [];
    const q4 = makeQueue(svc, ev4);
    const r4 = q4.send(base(fakeLlm(), `TOOLCALLS ${ASK}`));
    await wait(ev4, r4.runId, (e) => e.type === 'approvalRequired' || e.type === 'finish');
    const svc2 = new MastraService({ dataDir });
    out.F4_重開後suspendedRuns = (await svc2.suspendedRuns()).filter((x) => x.runId === r4.runId);
  });
});

// ---- G：gemma（共用伺服器，量小） ----
const envFile = 'spikes/08-mastra-utility/.env';
const env = fs.existsSync(envFile)
  ? Object.fromEntries(
      fs
        .readFileSync(envFile, 'utf8')
        .split(/\r?\n/)
        .filter((l) => /^[A-Z_]+=/.test(l))
        .map((l) => {
          const i = l.indexOf('=');
          return [l.slice(0, i), l.slice(i + 1).trim().replace(/^"|"$/g, '')];
        }),
    )
  : {};
let url = String(env.MODEL_URL ?? '').replace(/\/+$/, '');
if (url && !/\/v1$/.test(url)) url += '/v1';
const gemma = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: String(env.MODEL_ID ?? '').replace(/^[^/]+\//, ''),
  url,
  apiKey: String(env.API_KEY ?? ''),
  vision: true,
  reasoning: true,
});
const RUNS = 3;

describe.skipIf(!url)('G gemma', () => {
  const rows: Record<string, unknown>[] = [];
  afterAll(() => {
    const sum = (g: string) => {
      const r = rows.filter((x) => x.g === g);
      return {
        叫了ask_user: `${r.filter((x) => x.askUser).length}/${r.length}`,
        直接用文字問: `${r.filter((x) => !x.askUser && x.textAsks).length}/${r.length}`,
      };
    };
    out.G_摘要 = { G1_用斜線指定Skill: sum('G1'), G2_沒有Skill模糊要求: sum('G2') };
    out.G_每次 = rows;
  });
  const once = async (g: 'G1' | 'G2', n: number) => {
    const svc = new MastraService({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'spike47g-')) });
    const ev: ChatEvent[] = [];
    const q = makeQueue(svc, ev);
    const args =
      g === 'G1'
        ? base(gemma(), '使用「查詢行程與郵件」', { skills: [skillDir], skill: { id: 'skill-ab12', name: '查詢行程與郵件' } })
        : base(gemma(), '幫我整理近期某個主題的郵件');
    const t0 = Date.now();
    const r = q.send(args);
    await wait(ev, r.runId, (e) => e.type === 'approvalRequired' || e.type === 'finish', 180_000);
    const mine = ev.filter((e) => e.runId === r.runId);
    const ask = mine.find((e) => e.type === 'approvalRequired') as { toolName?: string; args?: unknown } | undefined;
    if (ask) q.stop(r.runId);
    const calls = mine.flatMap((e) => (e.type === 'toolCall' ? [`${e.toolName} ${JSON.stringify(e.args).slice(0, 160)}`] : []));
    let text = '';
    for (const e of mine) if (e.type === 'text') text += e.text;
    const row = {
      g,
      n,
      工具: calls,
      askUser: calls.some((c) => c.startsWith('ask_user')),
      textAsks: /[？?]/.test(text),
      回答: text.trim().slice(0, 200),
      sec: ((Date.now() - t0) / 1000).toFixed(1),
    };
    rows.push(row);
    console.log(JSON.stringify(row));
  };
  it('G1 用 / 指定 Skill', { timeout: 900_000 }, async () => {
    for (let i = 1; i <= RUNS; i++) await once('G1', i);
  });
  it('G2 沒有 Skill、模糊的要求', { timeout: 900_000 }, async () => {
    for (let i = 1; i <= RUNS; i++) await once('G2', i);
  });
});
