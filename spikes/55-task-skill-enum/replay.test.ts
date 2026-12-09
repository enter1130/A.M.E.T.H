// 技術驗證 55 第二輪：重現使用者那次的情境——同一段對話裡先「存成 Skill」，再請助理改成定時任務
// 第一輪（measure.test.ts）在新對話直接問，改之前也 5/5 填對 ID，重現不出來。
// 使用者那次（2026-12-09，唯讀查過）：skill_create 回「已存成 Skill「動漫與遊戲資訊專家」，在目前的個人檔案啟用了」（沒有 ID），
//   使用者也用中文名稱指定「是動漫與遊戲資訊專家這個skill」，最後「每天上午 09:00」→ createTask 的 skill 填了中文名稱。
// 做法：照那次的順序寫一段假的對話紀錄（內容改寫、不含使用者的資料），最後一句一樣，App 的流程、gemma、深度思考開：
//   A 照現在：存成 Skill 的結果沒有 ID
//   B 存成 Skill 的結果帶 ID：「已存成 Skill「動漫與遊戲資訊專家」（skill-2f58），在目前的個人檔案啟用了」
//   C 照現在的結果文字，但 createTask 的 skill 參數只能填能用的 ID（Mastra 原生的參數檢查；只在測試裡換，App 程式沒改）
//   各 5 次、A B C 輪流，每次新對話；跳出「建立任務」確認卡就停
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/55-task-skill-enum/vitest.config.ts replay
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it, vi } from 'vitest';
import { z } from 'zod';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';

const flags = vi.hoisted(() => ({ enumIds: null as string[] | null }));
vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  return {
    ...m,
    createTaskTools: (env: Parameters<typeof m.createTaskTools>[0]) => {
      const t = m.createTaskTools(env);
      if (flags.enumIds) {
        const ct = t.createTask as unknown as { inputSchema: z.ZodObject<z.ZodRawShape> };
        ct.inputSchema = ct.inputSchema.extend({
          skill: z
            .enum(flags.enumIds as [string, ...string[]])
            .optional()
            .describe('要用的 Skill 的內部名稱（例如 skill-7f3a），沒有就不填'),
        });
      }
      return t;
    },
  };
});
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/55-task-skill-enum';
const RUNS = 5;
const LAST = '動漫和遊戲簡報：每天上午 09:00，這樣就好';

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
const MODEL = String(env.MODEL_ID).replace(/^[^/]+\//, '');

const SKILLS = [
  ['skill-0dba', '日程與主題郵件彙整', '使用者要整理行程和特定主題的郵件時使用'],
  ['skill-2f58', '動漫與遊戲資訊專家', '專門處理 Anime News Network（動漫）與 Game Developer（遊戲開發）類型的 RSS 資訊，提供重點快訊、詳細摘要與閱讀建議。'],
  ['skill-9c1d', '動漫與遊戲一鍵整理器', '一鍵啟動模式：使用者只要說「整理動漫新聞」或「整理遊戲新聞」，就自動抓取指定網址並摘要。'],
];
const IDS = SKILLS.map((s) => s[0]!);
const ANIME = 'https://www.animenewsnetwork.com/news/rss.xml';
const GAME = 'https://www.gamedeveloper.com/feed';

let svc: MastraService;
let dataDir: string;
let skills: string[];
const PROFILE = 'p';
beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike55b-'));
  skills = SKILLS.map(([id, name, desc]) => {
    const d = path.join(dataDir, 'skills', id!);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(
      path.join(d, 'SKILL.md'),
      `---\nname: ${id}\ndescription: ${JSON.stringify(desc)}\nmetadata: ${JSON.stringify({ displayName: name })}\n---\n\n# ${name}\n用 RSS 工具抓內容，整理成重點快訊、詳細摘要、閱讀建議。\n`,
    );
    return d;
  });
  svc = new MastraService({ dataDir });
});

const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: MODEL,
  url,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

/** 照那次的順序：要 Skill → 存成 Skill（結果文字照這次的做法）→ 要網址寫進去 → 再存一個 → 改成任務 → 指定 Skill → 時間 */
async function seed(threadId: string, withId: boolean) {
  await svc.memory.createThread({ threadId, resourceId: PROFILE, title: '動漫與遊戲資訊' });
  const saved = (id: string, name: string) =>
    withId ? `已存成 Skill「${name}」（${id}），在目前的個人檔案啟用了` : `已存成 Skill「${name}」，在目前的個人檔案啟用了`;
  const call = (n: number, name: string, desc: string, id: string) => ({
    type: 'tool-invocation',
    toolInvocation: {
      state: 'result',
      toolCallId: `call-${threadId}-${n}`,
      toolName: 'skill_create',
      args: { name, description: desc, instructions: `# ${name}\n用 RSS 工具抓內容，整理成重點快訊、詳細摘要、閱讀建議。` },
      result: { ok: saved(id, name) },
    },
  });
  const turns: [string, unknown[]][] = [
    ['user', [{ type: 'text', text: `幫我做一個專門整理資訊的 skill，做成重點或詳細摘要，再建議我可以看的資訊。要整理 ${ANIME} 和 ${GAME}` }]],
    [
      'assistant',
      [
        { type: 'text', text: '好的！我來建立一個專門整理動漫與遊戲開發資訊的 Skill，請在確認卡按「建立」。' },
        call(1, '動漫與遊戲資訊專家', SKILLS[1]![2]!, 'skill-2f58'),
        { type: 'text', text: '好了！「動漫與遊戲資訊專家」這個 Skill 已經建立。之後給我這兩個網站的連結，我就會照它整理成重點快訊、詳細摘要和建議。' },
      ],
    ],
    ['user', [{ type: 'text', text: '不是啊，你這個skill還是要我提供連結啊？為什麼不是直接把這兩個連結放到skill裡面？？' }]],
    [
      'assistant',
      [
        { type: 'text', text: '明白了，我把兩個網址直接寫進指令，變成一鍵啟動的 Skill。' },
        call(2, '動漫與遊戲一鍵整理器', SKILLS[2]![2]!, 'skill-9c1d'),
        { type: 'text', text: '好了！「動漫與遊戲一鍵整理器」已經建立，之後只要說「整理動漫新聞」或「整理遊戲新聞」就可以。' },
      ],
    ],
    ['user', [{ type: 'text', text: '還是改成用任務的方式？就是定時整理，然後就是整理我提供的那兩個網址？這樣未來這個skill就可以重複利用' }]],
    [
      'assistant',
      [
        {
          type: 'text',
          text: '好主意！Skill 負責整理的做法，任務負責定時發動。我建議設兩個「讓助理做事」的任務：\n1. 每日動漫簡報：用「動漫與遊戲一鍵整理器」整理動漫新聞\n2. 每日遊戲簡報：用「動漫與遊戲一鍵整理器」整理遊戲新聞\n\n你想定在每天幾點？',
        },
      ],
    ],
    ['user', [{ type: 'text', text: '不是動漫與遊戲一鍵整理器，是動漫與遊戲資訊專家這個skill' }]],
    [
      'assistant',
      [
        {
          type: 'text',
          text: '了解！改用「動漫與遊戲資訊專家」這個 Skill，透過任務定時去抓你指定的兩個網址。請告訴我每天什麼時間收到這兩份簡報？',
        },
      ],
    ],
  ];
  const t0 = Date.now() - 600_000;
  await svc.memory.saveMessages({
    messages: turns.map(([role, parts], i) => ({
      id: `${threadId}-${i}`,
      role,
      threadId,
      resourceId: PROFILE,
      createdAt: new Date(t0 + i * 1000),
      content: { format: 2, parts },
    })) as never,
  });
}

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const sum = (v: string) => {
    const r = rows.filter((x) => x.variant === v);
    return {
      第一次就填對ID: `${r.filter((x) => x.firstOk).length}/${r.length}`,
      第一次填中文名稱: `${r.filter((x) => x.firstName).length}/${r.length}`,
      被參數檢查擋下: `${r.filter((x) => x.rejected).length}/${r.length}`,
      確認卡上的Skill是對的: `${r.filter((x) => x.cardOk).length}/${r.length}`,
      沒呼叫建立任務: `${r.filter((x) => !x.called).length}/${r.length}`,
    };
  };
  fs.writeFileSync(
    `${DIR}/out-replay.json`,
    JSON.stringify(
      {
        最後一句: LAST,
        摘要: { 'A 照現在': sum('A'), 'B 存成 Skill 的結果帶 ID': sum('B'), 'C 參數只能填 ID': sum('C') },
        每次: rows,
      },
      null,
      2,
    ),
  );
});

async function once(variant: 'A' | 'B' | 'C', n: number) {
  flags.enumIds = variant === 'C' ? IDS : null;
  const threadId = `t-${variant}-${n}`;
  await seed(threadId, variant === 'B');
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const t0 = Date.now();
  const r = queue.send({
    text: LAST,
    threadId,
    resourceId: PROFILE,
    llm: llm(),
    maxSteps: 8,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: dataDir,
    skills,
  } as AgentChatSendArgs);
  const mine = () => events.filter((e) => e.runId === r.runId);
  for (let i = 0; i < 4800; i++) {
    const ev = mine();
    if (ev.some((e) => e.type === 'finish')) break;
    if (ev.some((e) => e.type === 'approvalRequired')) {
      queue.stop(r.runId);
      for (let j = 0; j < 200 && !mine().some((e) => e.type === 'finish'); j++) await new Promise((x) => setTimeout(x, 50));
      break;
    }
    await new Promise((x) => setTimeout(x, 50));
  }
  const ev = mine();
  const calls = ev.flatMap((e) => (e.type === 'toolCall' && e.toolName === 'createTask' ? [e] : []));
  const results = ev.flatMap((e) => (e.type === 'toolResult' ? [e] : []));
  const card = ev.find((e) => e.type === 'approvalRequired');
  const skillOf = (a: unknown) => (a as { skill?: unknown } | undefined)?.skill;
  const first = skillOf(calls[0]?.args);
  const cardSkill =
    card && card.type === 'approvalRequired'
      ? (card.args as { action?: { skill?: { id?: string } } }).action?.skill?.id
      : undefined;
  let text = '';
  for (const e of ev) if (e.type === 'text') text += e.text;
  const row = {
    variant,
    n,
    秒: Math.round((Date.now() - t0) / 1000),
    called: calls.length > 0,
    每次填的skill: calls.map((c) => skillOf(c.args) ?? '（沒填）'),
    firstOk: first === 'skill-2f58',
    firstName: typeof first === 'string' && !first.startsWith('skill-'),
    rejected: calls.some((c) => results.some((x) => x.toolCallId === c.toolCallId && x.isError)),
    結果: calls
      .map((c) => results.find((x) => x.toolCallId === c.toolCallId))
      .filter(Boolean)
      .map((x) => JSON.stringify(x!.result).slice(0, 300)),
    確認卡的Skill: cardSkill ?? '（沒有）',
    cardOk: cardSkill === 'skill-2f58',
    工具順序: ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : [])).join(' → '),
    回答開頭: text.slice(0, 200),
  };
  rows.push(row);
  console.log(variant, n, row.秒 + 's', 'skill', JSON.stringify(row.每次填的skill), '卡', row.確認卡的Skill, '順序', row.工具順序);
}

it('A 照現在、B 結果帶 ID、C 參數只能填 ID，輪流各 5 次', async () => {
  for (let n = 1; n <= RUNS; n++) {
    await once('A', n);
    await once('B', n);
    await once('C', n);
  }
});
