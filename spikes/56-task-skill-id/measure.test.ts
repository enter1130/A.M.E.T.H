// 技術驗證 56：讓模型知道 Skill 的 ID——「存成 Skill」結果帶 ID（甲）、參數檢查失敗時列出能用的 ID（乙）
// 起因：技術驗證 55 第二輪重現了使用者那次（同一段對話先存成 Skill，模型只看過中文名稱，建立任務時把中文名稱填進 skill）。
// Mastra 原生的 Skill 清單只有 name（＝ID）、description，中文名稱在 metadata 不給模型（@mastra/core 1.86 formatSkillsCatalog）。
// 情境沿用 55 的假對話紀錄（內容改寫），App 的流程（MastraService＋ChatQueue）、gemma、深度思考開：
//   A 照現在
//   甲 存成 Skill 的結果帶 ID：「已存成 Skill「動漫與遊戲資訊專家」（skill-2f58），在目前的個人檔案啟用了」
//   乙 createTask 的 skill 維持一般文字，加一條檢查：對不到能用的 Skill 就失敗，訊息列出「ID（中文名稱）」；
//      Mastra 原生把檢查失敗的訊息當工具結果交回模型（tool-Z3bykc1m.js validateToolInput），只在測試裡換
//   甲乙 兩個都做
// 另外攔下模型原始的工具參數文字（包一層 fetch），查 55 那 21 次「參數不是合法的 JSON」是怎麼來的
// 跳出「建立任務」確認卡就停，不會真的建立任務。
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/56-task-skill-id/vitest.config.ts
//   只跑某幾種：$env:V='A,甲'；次數：$env:RUNS='2'
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it, vi } from 'vitest';
import { z } from 'zod';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';

const SKILLS = [
  ['skill-0dba', '日程與主題郵件彙整', '使用者要整理行程和特定主題的郵件時使用'],
  ['skill-2f58', '動漫與遊戲資訊專家', '專門處理 Anime News Network（動漫）與 Game Developer（遊戲開發）類型的 RSS 資訊，提供重點快訊、詳細摘要與閱讀建議。'],
  ['skill-9c1d', '動漫與遊戲一鍵整理器', '一鍵啟動模式：使用者只要說「整理動漫新聞」或「整理遊戲新聞」，就自動抓取指定網址並摘要。'],
] as const;

const flags = vi.hoisted(() => ({ check: false }));
vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  const list = [
    ['skill-0dba', '日程與主題郵件彙整'],
    ['skill-2f58', '動漫與遊戲資訊專家'],
    ['skill-9c1d', '動漫與遊戲一鍵整理器'],
  ];
  return {
    ...m,
    createTaskTools: (env: Parameters<typeof m.createTaskTools>[0]) => {
      const t = m.createTaskTools(env);
      if (flags.check) {
        const ct = t.createTask as unknown as { inputSchema: z.ZodObject<z.ZodRawShape> };
        ct.inputSchema = ct.inputSchema.extend({
          skill: z
            .string()
            .optional()
            .describe('要用的 Skill 的內部名稱（例如 skill-7f3a），沒有就不填')
            .refine((v) => v === undefined || list.some(([id]) => id === v), {
              message: `沒有這個 Skill。能用的：${list.map(([id, name]) => `${id}（${name}）`).join('、')}`,
            }),
        });
      }
      return t;
    },
  };
});
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/56-task-skill-id';
const RUNS = Number(process.env.RUNS ?? 5);
const ALL = ['A', '甲', '乙', '甲乙'] as const;
type V = (typeof ALL)[number];
const VARIANTS = (process.env.V ? process.env.V.split(',') : [...ALL]) as V[];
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

// ---- 攔下模型原始的工具參數（串流裡 tool_calls 的 arguments 接起來）----
const raw: { name: string; args: string }[] = [];
const pending: Promise<void>[] = [];
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const res = await origFetch(input, init);
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!res.body || !u.includes('/chat/completions')) return res;
  const [a, b] = res.body.tee();
  pending.push(
    (async () => {
      let text = '';
      const dec = new TextDecoder();
      const reader = b.getReader();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          text += dec.decode(value, { stream: true });
        }
      } catch {
        // 停止時串流中斷：用已經收到的部分
      }
      const calls: Record<number, { name: string; args: string }> = {};
      for (const line of text.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const d = line.slice(5).trim();
        if (!d || d === '[DONE]') continue;
        try {
          const j = JSON.parse(d) as {
            choices?: { delta?: { tool_calls?: { index: number; function?: { name?: string; arguments?: string } }[] } }[];
          };
          for (const tc of j.choices?.[0]?.delta?.tool_calls ?? []) {
            const s = (calls[tc.index] ??= { name: '', args: '' });
            if (tc.function?.name) s.name += tc.function.name;
            if (tc.function?.arguments) s.args += tc.function.arguments;
          }
        } catch {
          // 不是 JSON 的行略過
        }
      }
      raw.push(...Object.values(calls));
      if (process.env.DUMP && text.includes('tool_calls')) fs.appendFileSync(DIR + '/dump.txt', `=====\n${text}`);
    })(),
  );
  return new Response(a, { status: res.status, statusText: res.statusText, headers: res.headers });
}) as typeof fetch;

let svc: MastraService;
let dataDir: string;
let skills: string[];
const PROFILE = 'p';
beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike56-'));
  skills = SKILLS.map(([id, name, desc]) => {
    const d = path.join(dataDir, 'skills', id);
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

const ANIME = 'https://www.animenewsnetwork.com/news/rss.xml';
const GAME = 'https://www.gamedeveloper.com/feed';

/** 跟 55 第二輪一樣的假對話紀錄：要 Skill → 存成 Skill → 要網址寫進去 → 再存一個 → 改成任務 → 指定 Skill（中文名稱）→ 時間 */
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
        call(1, '動漫與遊戲資訊專家', SKILLS[1][2], 'skill-2f58'),
        { type: 'text', text: '好了！「動漫與遊戲資訊專家」這個 Skill 已經建立。之後給我這兩個網站的連結，我就會照它整理成重點快訊、詳細摘要和建議。' },
      ],
    ],
    ['user', [{ type: 'text', text: '不是啊，你這個skill還是要我提供連結啊？為什麼不是直接把這兩個連結放到skill裡面？？' }]],
    [
      'assistant',
      [
        { type: 'text', text: '明白了，我把兩個網址直接寫進指令，變成一鍵啟動的 Skill。' },
        call(2, '動漫與遊戲一鍵整理器', SKILLS[2][2], 'skill-9c1d'),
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
      [{ type: 'text', text: '了解！改用「動漫與遊戲資訊專家」這個 Skill，透過任務定時去抓你指定的兩個網址。請告訴我每天什麼時間收到這兩份簡報？' }],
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
    const c = (f: (x: Row) => boolean) => `${r.filter(f).length}/${r.length}`;
    return {
      確認卡的Skill對: c((x) => x.cardOk === true),
      確認卡是中文名稱: c((x) => x.cardName === true),
      確認卡沒有Skill: c((x) => x.確認卡的Skill === '（沒有）' && x.card === true),
      沒跳確認卡: c((x) => x.card !== true),
      被檢查擋下過: c((x) => x.rejected === true),
      參數不是JSON過: c((x) => (x.badJson as number) > 0),
    };
  };
  fs.writeFileSync(
    `${DIR}/out.json`,
    JSON.stringify(
      { 最後一句: LAST, 摘要: Object.fromEntries(VARIANTS.map((v) => [v, sum(v)])), 每次: rows },
      null,
      2,
    ),
  );
});

async function once(variant: V, n: number) {
  flags.check = variant === '乙' || variant === '甲乙';
  // 對話 ID 只能用英文（會放進 HTTP 標頭；第一次跑用了中文，甲乙丙全部 0 秒失敗）
  const threadId = `t-${{ A: 'a', 甲: 'b', 乙: 'c', 甲乙: 'bc' }[variant]}-${n}`;
  await seed(threadId, variant === '甲' || variant === '甲乙');
  raw.length = 0;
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
  await Promise.all(pending.splice(0));
  const ev = mine();
  const calls = ev.flatMap((e) => (e.type === 'toolCall' && e.toolName === 'createTask' ? [e] : []));
  const results = ev.flatMap((e) => (e.type === 'toolResult' ? [e] : []));
  const card = ev.find((e) => e.type === 'approvalRequired');
  const cardSkill =
    card && card.type === 'approvalRequired'
      ? (card.args as { action?: { skill?: { id?: string } } }).action?.skill?.id
      : undefined;
  const resText = calls.map((c) => {
    const x = results.find((y) => y.toolCallId === c.toolCallId);
    return x ? JSON.stringify(x.result) : '';
  });
  const rawTask = raw.filter((x) => x.name === 'createTask').map((x) => x.args);
  let text = '';
  for (const e of ev) if (e.type === 'text') text += e.text;
  const row = {
    variant,
    n,
    秒: Math.round((Date.now() - t0) / 1000),
    card: !!card,
    確認卡的Skill: cardSkill ?? '（沒有）',
    cardOk: cardSkill === 'skill-2f58',
    cardName: typeof cardSkill === 'string' && !cardSkill.startsWith('skill-'),
    rejected: resText.some((t) => t.includes('沒有這個 Skill')),
    badJson: resText.filter((t) => t.includes('could not be parsed')).length,
    每次填的skill: calls.map((c) => (c.args as { skill?: unknown } | undefined)?.skill ?? '（沒填或參數壞了）'),
    結果: resText.map((t) => t.slice(0, 300)),
    原始參數: rawTask,
    工具順序: ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : [])).join(' → '),
    回答開頭: text.slice(0, 200),
    錯誤: ev.flatMap((e) => (e.type === 'error' ? [`${e.message} ${e.detail ?? ''}`.slice(0, 400)] : [])),
  };
  rows.push(row);
  console.log(variant, n, row.秒 + 's', '卡', row.確認卡的Skill, '壞JSON', row.badJson, '擋', row.rejected, '順序', row.工具順序);
}

it('A、甲、乙、甲乙 輪流', async () => {
  for (let n = 1; n <= RUNS; n++) for (const v of VARIANTS) await once(v, n);
});
