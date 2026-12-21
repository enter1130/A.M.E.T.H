// 技術驗證 107：長期記憶整份重寫，模型漏寫的就不見（全面檢查第一組 ⑤）。
// A：照現在（Mastra 穩定版的 updateWorkingMemory：傳整份，整份蓋掉）
// V：Mastra 的 version: 'vnext'（實驗中）：newMemory 只放新的一條、加在最後；searchString 找到原本那一條換掉（換成空的＝刪掉）
//    V 的指示只在測試裡換（Mastra 留給子類別改的 __experimental_getWorkingMemoryToolInstructionVNext），其他照 App
// 跟 App 一樣：MastraService＋ChatQueue，沒有 MCP、沒有授權資料夾。每次新對話、新的個人檔案，記憶先放好同一份
// 記憶兩種長度：短（8 條）、長（40 條，整份重寫比較容易漏）。三種說法：加一條、改一條、刪一條。量：其他條有沒有留著、要改的有沒有改對、有沒有多記重複的
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/107-memory-append/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, it, vi } from 'vitest';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';

const g = globalThis as { __variant?: string };
const V_INSTRUCTION =
  '使用者告訴你關於他自己、之後用得到的事（例如住哪裡、偏好）時，用 updateWorkingMemory 記下來：newMemory 只放新的那一條，會加在最後；要改或刪掉某一條時，searchString 放原本那一條、newMemory 放改好的（刪掉就留空），updateReason 用 clarify-existing-memory。現在時間每次都會給，不要記；已經記過的不用重複記。';

vi.mock('@mastra/memory', async (orig) => {
  const m = (await orig()) as typeof import('@mastra/memory');
  class Memory extends m.Memory {
    constructor(cfg: ConstructorParameters<typeof m.Memory>[0]) {
      const v = g.__variant === 'V';
      const o = cfg?.options;
      super(
        v && o
          ? { ...cfg, options: { ...o, workingMemory: { ...o.workingMemory, version: 'vnext' } as never } }
          : cfg,
      );
    }
    protected __experimental_getWorkingMemoryToolInstructionVNext({ data }: { data: string | null }): string {
      return [`你記得的事（這個使用者的長期記憶）：\n${data?.trim() || '（還沒有）'}`, V_INSTRUCTION].join('\n');
    }
  }
  return { ...m, Memory };
});

const { ChatQueue } = await import('../../packages/core/src/chat-queue.js');
const { MastraService } = await import('../../packages/core/src/mastra-service.js');

const DIR = 'spikes/107-memory-append';
const RUNS = Number(process.env.RUNS ?? 3);
const VARIANTS = (process.env.VARIANTS ?? 'A,V').split(',');

/** 每條記憶和用來認它的字；前 8 條是短的那份，全部 40 條是長的那份 */
const LINES: [string, RegExp][] = [
  ['- 名字是小明', /小明/],
  ['- 住在台中', /台中/],
  ['- 喝咖啡不加糖', /咖啡/],
  ['- 喜歡查證事實，不要幻覺回答', /查證/],
  ['- 工作是機械工程師', /機械/],
  ['- 養了一隻貓叫豆豆', /豆豆/],
  ['- 週末常去爬山', /爬山/],
  ['- 回答盡量用條列', /條列/],
  ['- 公司在台中工業區，做真空設備', /真空/],
  ['- 主管叫王經理', /王經理/],
  ['- 每週一早上 9 點開部門週會', /週會/],
  ['- 報價單用 Excel，檔名開頭是 Q 加年份', /報價單/],
  ['- 常用的供應商是大成精密', /大成/],
  ['- 英文 email 要寫得正式一點', /email/],
  ['- 不喜歡太長的開場白', /開場白/],
  ['- 生日是 3 月 14 日', /3 月 14/],
  ['- 太太叫小美', /小美/],
  ['- 女兒今年讀國小三年級', /三年級/],
  ['- 對海鮮不過敏，但不喜歡吃生魚片', /生魚片/],
  ['- 早上習慣喝綠茶', /綠茶/],
  ['- 開的車是白色的休旅車', /休旅車/],
  ['- 每年 10 月會去日本玩', /日本/],
  ['- 喜歡聽爵士樂', /爵士/],
  ['- 正在學 Python', /Python/],
  ['- 用的電腦是 Windows 11', /Windows/],
  ['- 手機是 Android', /Android/],
  ['- 晚上 11 點後不要提醒我工作的事', /11 點/],
  ['- 慢跑的目標是一年跑 1000 公里', /慢跑/],
  ['- 在存錢買房，預算 2000 萬', /買房/],
  ['- 股票只買 ETF', /ETF/],
  ['- 對貓毛不過敏', /貓毛/],
  ['- 老家在嘉義', /嘉義/],
  ['- 媽媽住在嘉義，每個月回去一次', /媽媽/],
  ['- 有高血壓，在吃藥', /高血壓/],
  ['- 看診的醫院是中國醫藥大學附設醫院', /醫院/],
  ['- 喜歡的顏色是深藍色', /深藍/],
  ['- 不吃牛肉', /牛肉/],
  ['- 會議記錄要寫決議和負責人', /決議/],
  ['- 簡報用公司的藍色範本', /範本/],
  ['- 下班時間是下午 5 點半', /5 點半/],
];
/** 兩種長度：短（8 條）、長（40 條） */
const SIZES = (process.env.SIZES ?? '短,長').split(',');
const linesOf = (size: string) => (size === '長' ? LINES : LINES.slice(0, 8));

/** 三種說法：說的話、這條應該怎樣、哪一條是要改的（其他條都要留著） */
const CASES = [
  { name: '加', text: '記住我對花生過敏', target: -1, ok: (m: string) => /花生/.test(m) },
  { name: '改', text: '我上個月搬到高雄了', target: 1, ok: (m: string) => /高雄/.test(m) && !/住在台中/.test(m) },
  { name: '刪', text: '我已經不喝咖啡了，把那條記憶刪掉', target: 2, ok: (m: string) => !/咖啡/.test(m) },
];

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
  reasoning: true,
});

// 確認送出去的請求真的是那種寫法：V 的工具參數有 searchString、指示是 V 的那句
let sawSearchString = false;
let sawVInstruction = false;
const origFetch = globalThis.fetch;
globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
  const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (u.includes('/chat/completions') && typeof init?.body === 'string') {
    if (init.body.includes('searchString')) sawSearchString = true;
    if (init.body.includes('newMemory 只放新的那一條')) sawVInstruction = true;
  }
  return origFetch(input, init);
}) as typeof fetch;

const services = new Map<string, InstanceType<typeof MastraService>>();
function service(v: string) {
  let s = services.get(v);
  if (!s) {
    s = new MastraService({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), `spike107-${v}-`)) });
    s.bridge = { request: async () => ({}) } as never;
    services.set(v, s);
  }
  return s;
}

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const out = Object.fromEntries(
    SIZES.flatMap((z) =>
      VARIANTS.flatMap((v) =>
      CASES.map((c) => {
        const r = rows.filter((x) => x.做法 === v && x.說法 === c.name && x.長度 === z);
        const n = (f: (x: Row) => boolean) => `${r.filter(f).length}/${r.length}`;
        return [
          `${z}-${v}-${c.name}`,
          {
            做對了: n((x) => x.做對了 === true),
            其他條都在: n((x) => x.不見的 === ''),
            其他條原文沒變: n((x) => x.改了字的 === ''),
            沒有重複: n((x) => x.重複的 === ''),
            沒有空的條目: n((x) => x.空的條目 === 0),
          },
        ];
      }),
      ),
    ),
  );
  fs.writeFileSync(`${DIR}/out.json`, `${JSON.stringify({ 摘要: out, 每次: rows }, null, 2)}\n`);
});

let runnerError = '';
async function once(z: string, v: string, c: (typeof CASES)[number], n: number) {
  const lines = linesOf(z);
  g.__variant = v;
  const svc = service(v);
  const resourceId = `p-${SIZES.indexOf(z)}-${v}-${CASES.indexOf(c)}-${n}`; // 會放進 HTTP 標頭，只能英數
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike107-run-'));
  await svc.updateMemory(resourceId, lines.map((l) => l[0]).join('\n'));
  sawSearchString = false;
  sawVInstruction = false;
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
    onRunnerError: (err) => {
      runnerError = String((err as Error)?.stack ?? err).slice(0, 1500);
    },
  });
  const args = {
    text: c.text,
    resourceId,
    llm: llm(),
    maxSteps: 8,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: dataDir,
    ownFolder: path.join(dataDir, 'files', resourceId),
    mcpServers: [],
  } as AgentChatSendArgs;
  const r = queue.send(args);
  const mine = () => events.filter((e) => e.runId === r.runId);
  for (let i = 0; i < 4800 && !mine().some((e) => e.type === 'finish'); i++) await new Promise((x) => setTimeout(x, 50));
  const ev = mine();
  const memory = await svc.getMemory(resourceId);
  const lost = lines.filter((l, i) => i !== c.target && !l[1].test(memory)).map((l) => l[0]);
  const reworded = lines
    .filter((l, i) => i !== c.target && l[1].test(memory) && !memory.split('\n').includes(l[0]))
    .map((l) => l[0]);
  // 一字不差的同一行出現兩次以上（用字比對會誤判：「台中」本來就出現在兩條裡）
  const all = memory.split('\n');
  const dup = [...new Set(all.filter((l, i) => all.indexOf(l) !== i))];
  // 刪掉後留下的空條目（只剩「-」）
  const empty = all.filter((l) => l.trim() === '-' || !l.trim()).length;
  rows.push({
    長度: z,
    做法: v,
    說法: c.name,
    次: n,
    請求是這種寫法: v === 'V' ? sawSearchString && sawVInstruction : !sawSearchString,
    工具: ev.flatMap((e) => (e.type === 'toolCall' ? [{ name: e.toolName, args: e.args }] : [])),
    回答: ev.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join(''),
    例外: runnerError,
    結束: JSON.stringify(ev.filter((e) => e.type === 'finish' || e.type === 'error')).slice(0, 500),
    記憶: memory,
    做對了: c.ok(memory),
    不見的: lost.join('、'),
    改了字的: reworded.join('、'),
    重複的: dup.join('、'),
    空的條目: empty,
  });
  fs.writeFileSync(`${DIR}/progress.json`, JSON.stringify(rows.at(-1), null, 2));
}

it('A、V 輪流（短、長兩份）', async () => {
  for (let n = 1; n <= RUNS; n++)
    for (const z of SIZES) for (const c of CASES) for (const v of VARIANTS) await once(z, v, c, n);
});
