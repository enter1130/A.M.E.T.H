// 技術驗證 55：建立任務時 gemma 會不會把 Skill 的中文名稱填進 skill 參數；限定可選值（enum）後會不會填對、填錯會不會重填
// 起因：2026-12-09 使用者在對話裡請助理用 Skill 建立任務，存進去的是中文名稱「動漫與遊戲資訊專家」，任務頁顯示「這個 Skill 沒有啟用」
// 做法：跟 App 一樣用 MastraService（深度思考開），三個假的 Skill（暫存資料夾，名稱照使用者那次的樣子，不用使用者的資料）；
//   A 改之前：skill 是任意文字（測試裡把參數換回原本的 z.string()）；B 現在的程式：可選值只有能用的 Skill 的內部名稱
//   各 5 次、A B 交替，每次新對話；跳出「建立任務」確認卡就停（不建立）
// 量：每次呼叫 createTask 填的 skill、有沒有被參數檢查擋下、確認卡上的 Skill 對不對
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/55-task-skill-enum/vitest.config.ts
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, it, vi } from 'vitest';
import { z } from 'zod';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';

// A：把 createTask 的 skill 參數換回改之前的任意文字（其他照現在的程式）
const flags = vi.hoisted(() => ({ old: false }));
vi.mock('@projecta/tools', async (orig) => {
  const m = (await orig()) as typeof import('@projecta/tools');
  return {
    ...m,
    createTaskTools: (env: Parameters<typeof m.createTaskTools>[0]) => {
      const t = m.createTaskTools(env);
      if (flags.old) {
        const ct = t.createTask as unknown as { inputSchema: z.ZodObject<z.ZodRawShape> };
        ct.inputSchema = ct.inputSchema.extend({
          skill: z.string().optional().describe('要用的 Skill 的內部名稱（例如 skill-7f3a），沒有就不填'),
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
const QUESTION = '用動漫與遊戲資訊專家這個 Skill，建立每天早上 9 點的任務：整理 https://www.animenewsnetwork.com/news/rss.xml';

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

let svc: MastraService;
let dataDir: string;
let skills: string[];
const PROFILE = 'p';
const SKILLS = [
  ['skill-0dba', '日程與主題郵件彙整', '使用者要整理行程和特定主題的郵件時使用'],
  ['skill-2f58', '動漫與遊戲資訊專家', '使用者要查動漫、遊戲的新聞和資訊時使用'],
  ['skill-e7ac', '動漫與遊戲資訊整理', '使用者要把動漫、遊戲的資訊整理成簡報時使用'],
];
beforeAll(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike55-'));
  skills = SKILLS.map(([id, name, desc]) => {
    const d = path.join(dataDir, 'skills', id!);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(
      path.join(d, 'SKILL.md'),
      `---\nname: ${id}\ndescription: ${JSON.stringify(desc)}\nmetadata: ${JSON.stringify({ displayName: name })}\n---\n\n# ${name}\n照來源整理成條列重點。\n`,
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
      沒跳出確認卡: `${r.filter((x) => !x.card).length}/${r.length}`,
    };
  };
  fs.writeFileSync(
    `${DIR}/out.json`,
    JSON.stringify({ 問題: QUESTION, 摘要: { 'A 改之前（任意文字）': sum('A'), 'B 現在（只能填能用的 ID）': sum('B') }, 每次: rows }, null, 2),
  );
});

async function once(variant: 'A' | 'B', n: number) {
  flags.old = variant === 'A';
  const events: ChatEvent[] = [];
  const queue = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
  });
  const t0 = Date.now();
  const r = queue.send({
    text: QUESTION,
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
  const cardSkill = (card && card.type === 'approvalRequired'
    ? (card.args as { action?: { skill?: { id?: string } } }).action?.skill?.id
    : undefined);
  const row = {
    variant,
    n,
    秒: Math.round((Date.now() - t0) / 1000),
    每次填的skill: calls.map((c) => skillOf(c.args) ?? '（沒填）'),
    firstOk: first === 'skill-2f58',
    firstName: typeof first === 'string' && !first.startsWith('skill-'),
    rejected: calls.some((c) => results.some((x) => x.toolCallId === c.toolCallId && JSON.stringify(x.result).includes('skill'))),
    檢查的錯誤: calls
      .map((c) => results.find((x) => x.toolCallId === c.toolCallId))
      .filter(Boolean)
      .map((x) => JSON.stringify(x!.result).slice(0, 300)),
    card: !!card,
    確認卡的Skill: cardSkill ?? '（沒有）',
    cardOk: cardSkill === 'skill-2f58',
    工具順序: ev.flatMap((e) => (e.type === 'toolCall' ? [e.toolName] : [])).join(' → '),
  };
  rows.push(row);
  console.log(variant, n, row.秒 + 's', 'skill', JSON.stringify(row.每次填的skill), '卡', row.確認卡的Skill);
}

it('A 改之前、B 現在，交替各 5 次', async () => {
  for (let n = 1; n <= RUNS; n++) {
    await once('A', n);
    await once('B', n);
  }
});
