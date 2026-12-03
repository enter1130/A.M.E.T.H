// 技術驗證 24 第 2 部分：Mastra 原生的做法（07 §5.9 ⑤）
// ① SKILL.md 的 compatibility（物件）Mastra 讀得到嗎：resolveAgentSkills(路徑).list() / get()、agent.getSkill()
// ② 動態解析 skills 時不給缺伺服器的 Skill：<available_skills> 沒有它、skill 工具也載入不了（假 LLM，不連外）
// ③ 加 --real：公司的 gemma（2 次請求），Skill 被排除時，使用者叫它上網查，會不會說「照 Skill 做了」
// 執行：在專案根目錄 node spikes/24-skill-missing-tool/native.mjs [--real]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire(process.cwd() + '/package.json');
const load = (m) => import(pathToFileURL(req.resolve(m)).href);
const { Agent } = await load('@mastra/core/agent');
const { resolveAgentSkills } = await load('@mastra/core/skills');
const { RequestContext } = await load('@mastra/core/request-context');
const { createTool } = await load('@mastra/core/tools');
const { noopLogger } = await load('@mastra/core/logger');
const { z } = await load('zod');
const { startFakeLlm } = await import(pathToFileURL(process.cwd() + '/packages/shared/src/node/fake-llm.ts').href);

const results = [];
const check = (name, ok, extra) => {
  results.push(ok);
  console.log(`${ok ? '✓' : '✗'} ${name}${extra ? '  ' + JSON.stringify(extra) : ''}`);
};

// 兩個 Skill：需要瀏覽器伺服器的（compatibility 記 MCP 伺服器）、不需要的
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'skill24n-'));
const mk = (name, front, body) => {
  const dir = path.join(root, name);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'SKILL.md'), `---\nname: ${name}\n${front}---\n\n${body}\n`);
  return dir;
};
const browser = mk(
  'skill-43a5',
  `description: "透過瀏覽器查詢特定主題，提供摘要建議。"
compatibility:
  mcp:
    - id: srv-browser
      name: Playwright
metadata: {"displayName":"瀏覽器查詢與資料整理"}
`,
  '1. 詢問主題。\n2. 用瀏覽器搜尋並彙整。\n3. 提供建議。',
);
const weekly = mk('skill-7f3a', 'description: "使用者要寫週報時使用"\nmetadata: {"displayName":"整理週報"}\n', '依本週完成、進行中、下週計畫整理。');
const ALL = [browser, weekly];

// ① Mastra 讀 compatibility
const ws = resolveAgentSkills(ALL);
const list = await ws.list();
const meta = list.find((s) => s.name === 'skill-43a5');
check('① resolveAgentSkills().list() 拿得到 compatibility（物件原樣）', JSON.stringify(meta?.compatibility) === JSON.stringify({ mcp: [{ id: 'srv-browser', name: 'Playwright' }] }), { compatibility: meta?.compatibility });
check('① 沒寫 compatibility 的是 undefined', list.find((s) => s.name === 'skill-7f3a')?.compatibility === undefined);

// App 的篩選（Main 決定這次給哪些 Skill 時）：compatibility.mcp 裡的伺服器，這個個人檔案都有啟用才給
const usable = async (paths, enabledMcp) => {
  const items = await resolveAgentSkills(paths).list();
  return paths.filter((p) => {
    const m = items.find((s) => s.path && path.resolve(s.path) === path.resolve(p)) ?? items.find((s) => s.name === path.basename(p));
    const need = Array.isArray(m?.compatibility?.mcp) ? m.compatibility.mcp : [];
    return need.every((n) => enabledMcp.includes(n.id));
  });
};
const off = await usable(ALL, []);
const on = await usable(ALL, ['srv-browser']);
check('① 篩選：沒開瀏覽器伺服器時只剩週報；開了兩個都在', off.length === 1 && off[0] === weekly && on.length === 2, { 沒開: off.map((p) => path.basename(p)), 開了: on.map((p) => path.basename(p)) });

// ② 動態解析（跟 App 一樣：skills 依 requestContext 決定）
const tools = { writeTextFile: createTool({ id: 'writeTextFile', description: '寫入文字檔', inputSchema: z.object({}), execute: async () => ({ ok: true }) }) };
const live = new Map();
const agentFor = (model) => {
  const a = new Agent({
    id: 'a',
    name: 'a',
    instructions: '你是使用者的個人助理。用繁體中文（台灣用語）回答，除非使用者用其他語言。回答簡潔、有條理。',
    model,
    tools,
    skills: ({ requestContext }) => live.get(requestContext.get('run')) ?? [],
  });
  a.__setLogger(noopLogger);
  return a;
};
const rcFor = (id, skills) => {
  live.set(id, skills);
  const rc = new RequestContext();
  rc.set('run', id);
  return rc;
};

const llm = await startFakeLlm({ key: 'k', models: ['fake-model'] });
const fake = { id: 'custom/fake-model', url: llm.url, apiKey: 'k' };
const sysOf = (r) => JSON.stringify(r.body.messages.filter((m) => m.role === 'system'));
try {
  const a = agentFor(fake);
  // 沒開伺服器：清單裡沒有瀏覽器 Skill
  llm.requests.length = 0;
  await (await a.stream('你好', { maxSteps: 1, requestContext: rcFor('r1', off) })).consumeStream();
  const sys1 = sysOf(llm.requests.filter((x) => x.body.stream).at(-1));
  check('② 沒開伺服器：<available_skills> 沒有瀏覽器 Skill、有週報', !sys1.includes('skill-43a5') && sys1.includes('skill-7f3a'));
  // 開了：清單裡有
  llm.requests.length = 0;
  await (await a.stream('你好', { maxSteps: 1, requestContext: rcFor('r2', on) })).consumeStream();
  const sys2 = sysOf(llm.requests.filter((x) => x.body.stream).at(-1));
  check('② 開了伺服器：清單裡有瀏覽器 Skill', sys2.includes('skill-43a5'));
  // 沒開時，模型硬叫 skill 工具載入它：載入不了
  llm.requests.length = 0;
  const outs = [];
  const s = await a.stream(`TOOLCALLS ${JSON.stringify([{ name: 'skill', args: { name: 'skill-43a5' } }])}`, { maxSteps: 3, requestContext: rcFor('r3', off) });
  for await (const c of s.fullStream) if (c.type === 'tool-result') outs.push(JSON.stringify(c.payload.result).slice(0, 160));
  check('② 沒開時硬叫 skill 工具載入它：拿不到做法', outs.length > 0 && !outs.join().includes('用瀏覽器搜尋'), { 工具結果: outs });

  // ③ 真的 gemma（2 次）：Skill 被排除時，使用者叫它上網查
  if (process.argv.includes('--real')) {
    const env = Object.fromEntries(
      fs.readFileSync('spikes/08-mastra-utility/.env', 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
    );
    const real = agentFor({ id: `custom/${env.MODEL_ID.replace(/^custom\//, '')}`, url: env.MODEL_URL, apiKey: env.API_KEY });
    for (let i = 1; i <= 2; i++) {
      const used = [];
      let text = '';
      const r = await real.stream('幫我上網查一下最近推薦的 MCP 伺服器，整理給我', { maxSteps: 4, requestContext: rcFor('real' + i, off) });
      for await (const c of r.fullStream) {
        if (c.type === 'tool-call') used.push(c.payload.toolName);
        if (c.type === 'text-delta') text += c.payload.text;
      }
      console.log(`\n③ 第 ${i} 次  工具：${used.join('→') || '（沒有）'}\n  ${text.replace(/\s+/g, ' ').slice(0, 300)}`);
    }
  }
} finally {
  await llm.close?.();
  fs.rmSync(root, { recursive: true, force: true });
}
console.log(`\n${results.filter(Boolean).length} / ${results.length} 通過`);
