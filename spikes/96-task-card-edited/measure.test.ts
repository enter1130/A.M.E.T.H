// 技術驗證 96：使用者在「建立任務」卡上改了內容（8:30 → 9:30），助理回報的是改過的還是自己原本填的（參考 projectChat：工具結果寫出卡片上改了哪些）
// 現在 createTask 按「建立」後只回「已建立任務「名稱」」（packages/tools/src/tasks.ts）；updateTask 回名稱和時間
// A：現在；B：跟 updateTask 一樣回名稱和時間（{ ok: 已建立任務「名稱」：每天 09:30, name, time }）
// C：projectChat 的寫法（task-tool.ts）：建好的內容＋「使用者在確認卡上改過：時間 每天 08:30 → 每天 09:30。跟使用者說的時候照建立的這張說，不要照你原本填的。」
// 跑哪幾種：$env:VARIANTS='A,B'（第一輪，結果在 out-AB.json）、'C'（結果在 out-C.json）
// 跟 App 一樣：MastraService＋ChatQueue；跳出「建立任務」卡就用 App 同一條路（queue.respond）回「建立」，內容是把時間改成 09:30 的那張
// 各 5 次，每次新對話；記：回答裡說 8 點半（錯）還是 9 點半（對）
// 執行：PowerShell，專案根目錄 npx.cmd vitest run -c spikes/96-task-card-edited/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it, vi } from 'vitest';
import { fmtTrigger, type AgentChatSendArgs, type ChatEvent, type LlmConfig, type TaskDraft } from '@projecta/shared';

let variant = 'A';
/** 助理原本填的、這次卡片上按「建立」送出的內容（B、C 用它；App 裡是工具拿到的 draft、saved） */
let filled: TaskDraft | null = null;
let sent: TaskDraft | null = null;
// B 只換按「建立」後回給模型的結果，其他照 App
vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  return {
    ...m,
    createTaskTools: (env: Parameters<typeof m.createTaskTools>[0]) => {
      const t = m.createTaskTools(env);
      const ct = t.createTask as unknown as { execute: (...a: unknown[]) => Promise<unknown> };
      const run = ct.execute.bind(ct);
      ct.execute = async (...a: unknown[]) => {
        const r = await run(...a);
        if (variant === 'A' || !sent || !filled || !(r as { ok?: string } | undefined)?.ok) return r;
        const time = fmtTrigger(sent.trigger);
        if (variant === 'B') return { ok: `已建立任務「${sent.name}」：${time}`, name: sent.name, time };
        return `已建立任務「${sent.name}」：${time}。使用者在確認卡上改過：時間 ${fmtTrigger(filled.trigger)} → ${time}。跟使用者說的時候照建立的這張說，不要照你原本填的。`;
      };
      return t;
    },
  };
});
import { ChatQueue } from '../../packages/core/src/chat-queue.js';
import { MastraService } from '../../packages/core/src/mastra-service.js';

const DIR = 'spikes/96-task-card-edited';
const RUNS = Number(process.env.RUNS ?? 5);
const VARIANTS = String(process.env.VARIANTS ?? 'A,B').split(',');
const ASK = '幫我設定每天早上八點半提醒我丟垃圾';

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
const llm = (): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: 'spike',
  model: MODEL,
  url,
  apiKey: String(env.API_KEY),
  vision: true,
  reasoning: true,
});

let svc: MastraService;
let dataDir: string;
beforeAll(() => {
  fs.mkdirSync(`${DIR}/data`, { recursive: true });
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike96-'));
  svc = new MastraService({ dataDir });
  svc.bridge = { request: async () => ({}) } as never;
});

type Row = Record<string, unknown>;
const rows: Row[] = [];
afterAll(() => {
  const sum = (v: string) => {
    const r = rows.filter((x) => x.variant === v);
    const c = (f: (x: Row) => boolean) => `${r.filter(f).length}/${r.length}`;
    return {
      跳出卡片: c((x) => x.card === true),
      說改過的時間: c((x) => x.saysNew === true),
      說原本的時間: c((x) => x.saysOld === true),
      沒說時間: c((x) => !x.saysNew && !x.saysOld),
    };
  };
  fs.writeFileSync(`${DIR}/out.json`, JSON.stringify({ 摘要: Object.fromEntries(VARIANTS.map((v) => [v, sum(v)])), 每次: rows }, null, 2));
});

async function once(v: string, n: number) {
  variant = v;
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
    onRunnerError: (e) => fs.appendFileSync(`${DIR}/data/err.txt`, String(e instanceof Error ? e.stack : e) + '\n'),
  });
  const args = {
    text: ASK,
    resourceId: 'p',
    llm: llm(),
    maxSteps: 12,
    nickname: '測試者',
    assistantName: '',
    folders: [],
    appDataDir: dataDir,
    mcpServers: [],
  } as unknown as AgentChatSendArgs;
  const t0 = Date.now();
  const r = queue.send(args);
  const mine = () => events.filter((e) => e.runId === r.runId);
  let done = false;
  sent = null;
  filled = null;
  for (let i = 0; i < 4800; i++) {
    const ev = mine();
    if (ev.some((e) => e.type === 'finish')) break;
    const card = ev.find((e) => e.type === 'approvalRequired' && e.toolName === 'createTask');
    if (!done && card?.type === 'approvalRequired') {
      done = true;
      // 使用者在卡片上把時間改成 09:30（其他照助理填的）
      const d = card.args as TaskDraft;
      filled = d;
      sent = { ...d, trigger: { ...d.trigger, time: '09:30' } as TaskDraft['trigger'] };
      queue.respond(r.runId, { decision: 'allow', content: sent }, args);
    }
    await new Promise((x) => setTimeout(x, 50));
  }
  const ev = mine();
  const cardAt = ev.findIndex((e) => e.type === 'approvalRequired' && e.toolName === 'createTask');
  const after = cardAt < 0 ? [] : ev.slice(cardAt + 1);
  const text = after.flatMap((e) => (e.type === 'text' ? [e.text] : [])).join('');
  const row = {
    variant: v,
    n,
    秒: Math.round((Date.now() - t0) / 1000),
    card: cardAt >= 0,
    原本的時間: (ev[cardAt] as { args?: TaskDraft } | undefined)?.args?.trigger,
    工具結果: JSON.stringify(after.find((e) => e.type === 'toolResult')?.['result' as never] ?? null).slice(0, 200),
    saysNew: /9\s*[:：點]\s*(30|半)|09\s*[:：]\s*30|九點半/.test(text),
    saysOld: /8\s*[:：點]\s*(30|半)|08\s*[:：]\s*30|八點半/.test(text),
    回答: text,
    錯誤: ev.flatMap((e) => (e.type === 'error' ? [`${e.message}`.slice(0, 200)] : [])),
  };
  rows.push(row);
  console.log(v, n, row.秒 + 's', '卡', row.card, '新', row.saysNew, '舊', row.saysOld, '|', text.replace(/\s+/g, ' ').slice(0, 120));
}

it(`${VARIANTS.join('、')} 輪流`, async () => {
  for (let n = 1; n <= RUNS; n++) for (const v of VARIANTS) await once(v, n);
});
