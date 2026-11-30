// 技術驗證 18：Mastra 原生的 Skill（09 §17）
// 第 1 段（假 LLM，不連外）：skills 用函式、SKILL.md 路徑；清單有附在指示裡、多了多少字；skill / skill_read / skill_search 工具；
//   照腳本呼叫 skill → skill_read 拿得到做法和參考檔；跟工具搜尋（ToolSearchProcessor）一起用沒有衝突
// 第 2 段（加 --real，公司的 gemma，少量請求）：沒指定時會不會自己挑；決定 ① 的 A（指示加一句請它啟用）、B（直接放做法）
// 執行：在專案根目錄 node spikes/18-skills/spike.mjs [--real]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire(process.cwd() + '/package.json');
const load = (m) => import(pathToFileURL(req.resolve(m)).href);
const { Agent } = await load('@mastra/core/agent');
const { ToolSearchProcessor } = await load('@mastra/core/processors');
const { createTool } = await load('@mastra/core/tools');
const { noopLogger } = await load('@mastra/core/logger');
const { z } = await load('zod');
const { startFakeLlm } = await import(pathToFileURL(process.cwd() + '/packages/shared/src/node/fake-llm.ts').href);

const results = [];
const check = (name, ok, extra) => {
  results.push(ok);
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '  ' + JSON.stringify(extra) : ''}`);
};

// ---- 兩個 Skill（App 會存在 userData/skills/<內部名稱>/SKILL.md；中文名稱放 metadata） ----
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-'));
const mk = (name, zh, when, body, refs = {}) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${when}\nmetadata:\n  displayName: ${zh}\n---\n\n${body}\n`,
  );
  for (const [f, t] of Object.entries(refs)) fs.writeFileSync(path.join(dir, f), t);
  return dir;
};
const weekly = mk(
  'skill-7f3a',
  '整理週報',
  '使用者要寫週報、整理這週做了什麼時使用',
  '# 整理週報\n1. 依「本週完成」「進行中」「下週計畫」三段整理。\n2. 每段最多 5 點，用條列。\n3. 最後加一行「需要協助」。格式照參考檔 範本.md。',
  { '範本.md': '## 本週完成\n- …\n## 進行中\n- …\n## 下週計畫\n- …\n需要協助：…' },
);
const quote = mk('skill-2b91', '報價單計算', '使用者要算報價單的總金額、稅額時使用', '# 報價單計算\n小計加總後加 5% 營業稅，四捨五入到整數，用 NT$ 表示。');

const builtin = {
  getAuthorizedFolders: createTool({ id: 'getAuthorizedFolders', description: '列出使用者授權的資料夾', inputSchema: z.object({}), execute: async () => ({ folders: [] }) }),
};
const mcp = {};
for (let i = 0; i < 25; i++)
  mcp[`notion_tool_${i}`] = createTool({ id: `notion_tool_${i}`, description: `Notion 工具 ${i}`, inputSchema: z.object({}), execute: async () => ({ ok: true }) });

const agentFor = (model, skills) => {
  const a = new Agent({
    id: 'a',
    name: 'a',
    instructions: '你是使用者的個人助理。用繁體中文回答。',
    model,
    tools: builtin,
    // 每次回答依「這個個人檔案啟用的清單」決定（App 會從 requestContext 拿）
    skills: () => skills,
  });
  a.__setLogger(noopLogger);
  return a;
};

const llm = await startFakeLlm({ key: 'k', models: ['fake-model'] });
const fake = { id: 'custom/fake-model', url: llm.url, apiKey: 'k' };
const last = () => llm.requests.filter((x) => x.body.stream).at(-1);
const sysText = (r) => JSON.stringify(r.body.messages.filter((m) => m.role === 'system'));
try {
  // 1. 清單附在指示裡、多了多少字；三個工具
  llm.requests.length = 0;
  await (await agentFor(fake, []).stream('你好', { maxSteps: 1 })).consumeStream();
  const base = sysText(last()).length;
  llm.requests.length = 0;
  await (await agentFor(fake, [weekly, quote]).stream('你好', { maxSteps: 1 })).consumeStream();
  const r1 = last();
  const tools = (r1.body.tools ?? []).map((t) => t.function.name);
  check('1. 清單附在指示裡（名稱、描述），工具有 skill / skill_read / skill_search', sysText(r1).includes('skill-7f3a') && sysText(r1).includes('週報') && ['skill', 'skill_read'].every((t) => tools.includes(t)), {
    工具: tools,
    指示多了: sysText(r1).length - base,
  });

  // 2. 照腳本：啟用 → 讀參考檔，拿得到做法和範本
  llm.requests.length = 0;
  const script = JSON.stringify([
    { name: 'skill', args: { name: 'skill-7f3a' } },
    { name: 'skill_read', args: { skillName: 'skill-7f3a', path: '範本.md' } },
  ]);
  const s2 = await agentFor(fake, [weekly, quote]).stream(`TOOLCALLS ${script}`, { maxSteps: 5 });
  const outs = [];
  for await (const c of s2.fullStream) if (c.type === 'tool-result' || c.type === 'tool-error') outs.push({ t: c.payload.toolName, r: JSON.stringify(c.payload.result ?? c.payload.error).slice(0, 160) });
  check('2. skill 啟用拿到做法、skill_read 拿到參考檔', outs.some((o) => o.t === 'skill' && o.r.includes('本週完成')) && outs.some((o) => o.t === 'skill_read' && o.r.includes('下週計畫')), outs);

  // 3. 跟工具搜尋一起用：MCP 工具被收起來，skill 工具還在
  llm.requests.length = 0;
  await (
    await agentFor(fake, [weekly]).stream('你好', {
      maxSteps: 1,
      inputProcessors: [new ToolSearchProcessor({ tools: mcp, search: { topK: 5 }, storage: 'context', injectCatalog: true })],
    })
  ).consumeStream();
  const t3 = (last().body.tools ?? []).map((t) => t.function.name);
  check('3. 跟工具搜尋一起用：skill 工具還在、MCP 工具沒直接送', t3.includes('skill') && !t3.some((n) => n.startsWith('notion_')), { 工具: t3 });

  // 4. 這個個人檔案沒啟用任何 Skill：沒有清單、沒有 skill 工具
  llm.requests.length = 0;
  await (await agentFor(fake, []).stream('你好', { maxSteps: 1 })).consumeStream();
  const t4 = (last().body.tools ?? []).map((t) => t.function.name);
  check('4. 沒啟用 Skill：沒有 skill 工具', !t4.includes('skill'), { 工具: t4 });

  // ---- 第 2 段：公司的 gemma ----
  if (process.argv.includes('--real')) {
    const env = Object.fromEntries(
      fs.readFileSync('spikes/08-mastra-utility/.env', 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => {
        const i = l.indexOf('=');
        return [l.slice(0, i), l.slice(i + 1).trim().replace(/^"|"$/g, '')];
      }),
    );
    let url = env.MODEL_URL.replace(/\/+$/, '');
    if (!/\/v1$/.test(url)) url += '/v1';
    const real = { id: `custom/${env.MODEL_ID}`, url, apiKey: env.API_KEY };
    const ask = async (label, q, opts = {}) => {
      const used = [];
      let text = '';
      const t0 = Date.now();
      const s = await agentFor(real, [weekly, quote]).stream(q, { maxSteps: 4, ...opts });
      for await (const c of s.fullStream) {
        if (c.type === 'tool-call') used.push(`${c.payload.toolName}(${JSON.stringify(c.payload.args).slice(0, 50)})`);
        if (c.type === 'text-delta') text += c.payload.text;
      }
      console.log(`\n[${label}] ${q}\n  工具：${used.join(' → ') || '（沒有）'}\n  回答：${text.replace(/\s+/g, ' ').slice(0, 160)}\n  ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
      return { used, text };
    };
    const w = await ask('沒指定', '幫我整理這週的週報：完成了報價系統上線、修了兩個登入的 bug；還在做客戶 B 的需求；下週要準備展示會。');
    check('5. 沒指定時自己挑到「整理週報」並啟用', w.used.some((u) => u.startsWith('skill(') && u.includes('skill-7f3a')), { 工具: w.used });
    const a = await ask('A：指示加一句', '這張報價單：品項 A 12,000、品項 B 3,500、運費 800。', {
      instructions: '你是使用者的個人助理。用繁體中文回答。\n使用者這次指定了 Skill「報價單計算」（skill-2b91）：請先用 skill 工具啟用它，照它的做法回答。',
    });
    check('6. 決定 ① A：指示加一句，模型會先啟用指定的 Skill', a.used.some((u) => u.startsWith('skill(') && u.includes('skill-2b91')), { 工具: a.used, 有稅: /5%|稅/.test(a.text) });
    const b = await ask('B：直接放做法', '這張報價單：品項 A 12,000、品項 B 3,500、運費 800。', {
      instructions: '你是使用者的個人助理。用繁體中文回答。\n使用者這次指定了 Skill「報價單計算」，照這個做法回答：\n小計加總後加 5% 營業稅，四捨五入到整數，用 NT$ 表示。',
    });
    check('7. 決定 ① B：直接放做法，回答照做法（有加稅）', /5%|稅/.test(b.text), { 工具: b.used });
  }
} finally {
  await llm.close?.();
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(`\n結果：${results.filter(Boolean).length}/${results.length} 通過`);
process.exit(results.every(Boolean) ? 0 : 1);
