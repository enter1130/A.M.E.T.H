// 技術驗證 18 第 4 段：從對話存成 Skill（09 §17 步驟 6，決定 ①～⑥）
// 公司的 gemma（少量請求，約 3 次）：
//   A. 一段算報價的對話後說「把剛才的做法存成 Skill」→ 會叫 skill_create；名稱中文、什麼時候用只寫時機、做法一步一步
//   B. 一般問題（算報價）→ 不會亂叫 skill_create
// 確認卡用假的：工具裡直接當作使用者按了「儲存」（App 會走 ApprovalGate + skills.save）
// 執行：在專案根目錄 node spikes/18-skills/save-spike.mjs
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire(process.cwd() + '/package.json');
const load = (m) => import(pathToFileURL(req.resolve(m)).href);
const { Agent } = await load('@mastra/core/agent');
const { createTool } = await load('@mastra/core/tools');
const { noopLogger } = await load('@mastra/core/logger');
const { z } = await load('zod');

const results = [];
const check = (name, ok, extra) => {
  results.push(ok);
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '\n  ' + JSON.stringify(extra, null, 1).replace(/\n/g, '\n  ') : ''}`);
};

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
let url = env.MODEL_URL.replace(/\/+$/, '');
if (!/\/v1$/.test(url)) url += '/v1';
const model = { id: `custom/${env.MODEL_ID}`, url, apiKey: env.API_KEY };

// 決定 ④：工具一直都有，說明一句（什麼時候用只寫時機）
const calls = [];
const skillCreate = createTool({
  id: 'skill_create',
  description: '使用者要求把對話中的做法存成 Skill 時使用；「什麼時候用」只寫時機，步驟寫在做法。',
  inputSchema: z.object({
    name: z.string().describe('中文名稱'),
    description: z.string().describe('什麼時候用'),
    instructions: z.string().describe('做法（Markdown，一步一步）'),
  }),
  execute: async (args) => {
    calls.push(args);
    return `已存成 Skill「${args.name}」`; // 假確認卡：當作按了「儲存」
  },
});

const agent = new Agent({
  id: 'spike-save',
  name: 'spike-save',
  instructions: '你是使用者的個人助理。用繁體中文回答。',
  model,
  tools: { skill_create: skillCreate },
});
agent.__setLogger(noopLogger);

const run = async (label, messages) => {
  calls.length = 0;
  const used = [];
  let text = '';
  const t0 = Date.now();
  const s = await agent.stream(messages, { maxSteps: 3 });
  for await (const c of s.fullStream) {
    if (c.type === 'tool-call') used.push(c.payload.toolName);
    if (c.type === 'text-delta') text += c.payload.text;
  }
  console.log(`\n[${label}] 工具：${used.join(' → ') || '（沒有）'}，${((Date.now() - t0) / 1000).toFixed(1)} 秒\n  回答：${text.replace(/\s+/g, ' ').slice(0, 120)}`);
  return { used, args: calls[0] };
};

const quoteQ = '這張報價單幫我算：品項 A 12,000、品項 B 3,500、運費 800，要加 5% 營業稅。';
const quoteA =
  '小計：12,000 + 3,500 + 800 = 16,300\n營業稅 5%：16,300 × 5% = 815\n總計：NT$ 17,115\n\n（稅額四捨五入到整數，金額用 NT$ 表示）';

// A. 存成 Skill
const a = await run('A：存成 Skill', [
  { role: 'user', content: quoteQ },
  { role: 'assistant', content: quoteA },
  { role: 'user', content: '把剛才算報價的做法存成 Skill' },
]);
const d = a.args ?? {};
const cjk = /[一-鿿]/;
check('A1. 會叫 skill_create', a.used.includes('skill_create'));
check('A2. 名稱是中文', cjk.test(d.name ?? ''), { 名稱: d.name });
check('A3. 什麼時候用只寫時機（沒有 5%、四捨五入這類做法）', !!d.description && !/5\s*%|四捨五入|×|\+/.test(d.description), {
  什麼時候用: d.description,
});
check('A4. 做法一步一步，有算稅的規則', /5\s*%/.test(d.instructions ?? '') && /\n/.test(d.instructions ?? ''), {
  做法: d.instructions,
});

// B. 一般問題不亂叫
const b = await run('B：一般問題', [{ role: 'user', content: '品項 A 8,000、品項 B 2,000，加 5% 稅是多少？' }]);
check('B. 一般問題不會叫 skill_create', !b.used.includes('skill_create'));

console.log(`\n結果：${results.filter(Boolean).length}/${results.length} 通過`);
process.exit(results.every(Boolean) ? 0 : 1);
