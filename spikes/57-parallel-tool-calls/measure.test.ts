// 技術驗證 57：一次呼叫兩個工具時參數壞掉——請求帶 parallel_tool_calls: false 有沒有用
// 起因：技術驗證 56 的 dump.txt：模型在同一個回答裡呼叫兩次 createTask，伺服器（SGLang）把兩個呼叫標成同一個 index，
//   AI SDK 依 index 把參數接成 {…}{…}，Mastra 回「the provided JSON could not be parsed」，模型再一個一個重試。
// 情境沿用 56 的假對話紀錄（「存成 Skill」結果帶 ID，跟 App 現在一樣），App 的流程（MastraService＋ChatQueue）、gemma、深度思考開：
//   A 照現在
//   P 請求加 parallel_tool_calls: false（OpenAI 的標準參數）；App 要做會經 Mastra 原生的 providerOptions.custom 放進請求，
//     這裡為了不改 App 程式，在 fetch 這層加進請求內容（只在測試裡）
// 確認卡一律按「建立」（假的 Main：存了就回成功），一直跑到回答結束，看兩個任務是不是都建得起來。
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/57-parallel-tool-calls/vitest.config.ts
//   只跑某幾種：$env:V='A'；次數：$env:RUNS='2'
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/57-parallel-tool-calls';
const RUNS = Number(process.env.RUNS ?? 5);
const ALL = ['A', 'P'] as const;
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

const SKILLS = [
  ['skill-0dba', '日程與主題郵件彙整', '使用者要整理行程和特定主題的郵件時使用'],
  ['skill-2f58', '動漫與遊戲資訊專家', '專門處理 Anime News Network（動漫）與 Game Developer（遊戲開發）類型的 RSS 資訊，提供重點快訊、詳細摘要與閱讀建議。'],
  ['skill-9c1d', '動漫與遊戲一鍵整理器', '一鍵啟動模式：使用者只要說「整理動漫新聞」或「整理遊戲新聞」，就自動抓取指定網址並摘要。'],
] as const;

// ---- fetch 這一層：P 加 parallel_tool_calls: false；記下每個回應裡的工具呼叫（同一個回應幾個、index）----
const state = { parallelOff: false };
type Resp = { status: number; sent: boolean | undefined; calls: { id: string; index: number; name: string }[]; err?: string };
const resps: Resp[] = [];
const pending: Promise<void>[] = [];
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!u.includes('/chat/completions')) return origFetch(input, init);
  let sent: boolean | undefined;
  if (init?.body && typeof init.body === 'string') {
    const body = JSON.parse(init.body) as Record<string, unknown>;
    if (state.parallelOff) body.parallel_tool_calls = false;
    sent = body.parallel_tool_calls as boolean | undefined;
    init = { ...init, body: JSON.stringify(body) };
  }
  const res = await origFetch(input, init);
  const r: Resp = { status: res.status, sent, calls: [] };
  resps.push(r);
  if (!res.ok) {
    r.err = (await res.clone().text()).slice(0, 500);
    return res;
  }
  if (!res.body) return res;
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
        // 中斷：用收到的部分
      }
      for (const line of text.split('\n')) {
        if (!line.startsWith('data:')) continue;
        const d = line.slice(5).trim();
        if (!d || d === '[DONE]') continue;
        try {
          const j = JSON.parse(d) as {
            choices?: { delta?: { tool_calls?: { id?: string; index: number; function?: { name?: string } }[] } }[];
          };
          for (const tc of j.choices?.[0]?.delta?.tool_calls ?? [])
            if (tc.id) r.calls.push({ id: tc.id, index: tc.index, name: tc.function?.name ?? '' });
        } catch {
          // 略過
        }
      }
    })(),
  );
  return new Response(a, { status: res.status, statusText: res.statusText, headers: res.headers });
}) as typeof fetch;

let svc: MastraService;
let dataDir: string;
let skills: string[];
const PROFILE = 'p';
const savedTasks: unknown[] = [];
beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike57-'));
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
  // 假的 Main：任務存了就回成功（不會真的建立）
  svc.bridge = {
    request: async (fn: string, a: unknown) => {
      if (fn === 'tasks.save') {
        savedTasks.push(a);
        return { ok: true };
      }
      return { ok: true };
    },
  } as never;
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

/** 跟 56 一樣的假對話紀錄；「存成 Skill」結果帶 ID（App 現在的寫法） */
async function seed(threadId: string) {
  await svc.memory.createThread({ threadId, resourceId: PROFILE, title: '動漫與遊戲資訊' });
  const saved = (id: string, name: string) => `已存成 Skill「${name}」（${id}），在目前的個人檔案啟用了`;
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
    const avg = (k: string) => (r.reduce((s, x) => s + (x[k] as number), 0) / (r.length || 1)).toFixed(1);
    return {
      次數: r.length,
      參數壞掉過: `${r.filter((x) => (x.壞掉的呼叫 as number) > 0).length}/${r.length}`,
      一個回應裡有兩個以上工具呼叫: `${r.filter((x) => (x.一次多個的回應 as number) > 0).length}/${r.length}`,
      伺服器回錯誤: `${r.filter((x) => (x.伺服器錯誤 as string[]).length > 0).length}/${r.length}`,
      建立的任務數: r.map((x) => x.建立的任務數).join(','),
      平均請求數: avg('請求數'),
      平均秒數: avg('秒'),
    };
  };
  fs.writeFileSync(
    `${DIR}/out.json`,
    JSON.stringify({ 最後一句: LAST, 摘要: Object.fromEntries(VARIANTS.map((v) => [v, sum(v)])), 每次: rows }, null, 2),
  );
});

async function once(variant: V, n: number) {
  state.parallelOff = variant === 'P';
  const threadId = `t-${variant.toLowerCase()}-${n}`;
  await seed(threadId);
  resps.length = 0;
  savedTasks.length = 0;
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
    maxSteps: 12,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: dataDir,
    skills,
  } as AgentChatSendArgs);
  const mine = () => events.filter((e) => e.runId === r.runId);
  const answered = new Set<string>();
  let cards = 0;
  for (let i = 0; i < 6000; i++) {
    const ev = mine();
    if (ev.some((e) => e.type === 'finish')) break;
    // 確認卡一律按「建立」（最多 4 張，避免一直建）
    for (const e of ev)
      if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
        answered.add(e.toolCallId);
        cards++;
        const decision = cards <= 4 ? 'allow' : 'deny';
        for (let j = 0; j < 100; j++) {
          if (queue.respond(r.runId, { decision })) break;
          await new Promise((x) => setTimeout(x, 50));
        }
      }
    await new Promise((x) => setTimeout(x, 50));
  }
  await Promise.all(pending.splice(0));
  const ev = mine();
  const calls = ev.flatMap((e) => (e.type === 'toolCall' ? [e] : []));
  const results = ev.flatMap((e) => (e.type === 'toolResult' ? [e] : []));
  const resText = calls.map((c) => {
    const x = results.find((y) => y.toolCallId === c.toolCallId);
    return x ? JSON.stringify(x.result) : '';
  });
  let text = '';
  for (const e of ev) if (e.type === 'text') text += e.text;
  const row = {
    variant,
    n,
    秒: Math.round((Date.now() - t0) / 1000),
    請求數: resps.length,
    送出的parallel_tool_calls: [...new Set(resps.map((x) => String(x.sent)))],
    伺服器錯誤: resps.flatMap((x) => (x.err ? [`${x.status} ${x.err}`] : [])),
    一次多個的回應: resps.filter((x) => x.calls.length > 1).length,
    每個回應的工具呼叫: resps.map((x) => x.calls.map((c) => `${c.name}#${c.index}`).join('+') || '-'),
    壞掉的呼叫: resText.filter((t) => t.includes('could not be parsed')).length,
    確認卡: cards,
    建立的任務數: savedTasks.length,
    建立的任務: savedTasks.map((t) => {
      const d = (t as { draft?: { name?: string; action?: { skill?: { id?: string } } } }).draft;
      return `${d?.name ?? '?'}（${d?.action?.skill?.id ?? '沒有 Skill'}）`;
    }),
    工具順序: calls.map((c) => c.toolName).join(' → '),
    錯誤: ev.flatMap((e) => (e.type === 'error' ? [`${e.message} ${e.detail ?? ''}`.slice(0, 300)] : [])),
    回答結尾: text.slice(-200),
  };
  rows.push(row);
  console.log(variant, n, row.秒 + 's', '請求', row.請求數, '壞', row.壞掉的呼叫, '一次多個', row.一次多個的回應, '任務', JSON.stringify(row.建立的任務), '錯', row.伺服器錯誤.length + row.錯誤.length);
}

it('A、P 輪流', async () => {
  for (let n = 1; n <= RUNS; n++) for (const v of VARIANTS) await once(v, n);
});
