// 技術驗證 15：Mastra 內建的 ToolSearchProcessor（工具搜尋）
// 目的：MCP 工具變多時，平常不把它們的說明送給模型，模型需要時「搜尋 → 載入 → 使用」
// 做法：內建工具照常給（一直看得到）；MCP 工具交給 ToolSearchProcessor 當作可搜尋的清單（每次回答建立一個）
// 第 1 段：假 LLM（不連外）確認機制；第 2 段（加 --real）：公司的 LLM 送少量請求，看 gemma 會不會用
// 執行：在專案根目錄 node spikes/15-tool-search/spike.mjs [--real]
import fs from 'node:fs';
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

// ---- 工具：內建 2 個（一直看得到）；MCP 30 個（可搜尋），其中 1 個是真的要用的 ----
const calls = [];
const builtin = {
  getAuthorizedFolders: createTool({ id: 'getAuthorizedFolders', description: '列出使用者授權的資料夾', inputSchema: z.object({}), execute: async () => (calls.push('getAuthorizedFolders'), { folders: ['C:/Docs'] }) }),
  readFile: createTool({ id: 'readFile', description: '讀取授權資料夾裡的檔案內容', inputSchema: z.object({ path: z.string() }), execute: async () => ({ text: 'x' }) }),
};
const topics = ['頁面', '資料庫', '留言', '使用者', '團隊', '區塊', '搜尋', '匯出', '範本', '權限'];
const verbs = ['建立', '讀取', '更新'];
const mcp = {};
for (const t of topics)
  for (const v of verbs) {
    const id = `notion_${v === '建立' ? 'create' : v === '讀取' ? 'get' : 'update'}_${topics.indexOf(t)}`;
    mcp[id] = createTool({
      id,
      description: `Notion：${v}${t}。` + '說明'.repeat(40), // 模擬 MCP 工具很長的說明
      inputSchema: z.object({ id: z.string().describe(`${t}的 ID`), content: z.string().optional() }),
      execute: async () => (calls.push(id), { ok: true }),
    });
  }
mcp.notion_echo = createTool({
  id: 'notion_echo',
  description: 'Notion：回聲測試，把收到的文字原樣回傳（echo）',
  inputSchema: z.object({ text: z.string() }),
  execute: async ({ text }) => (calls.push('notion_echo'), { echo: text }),
});

function agentFor(model) {
  const a = new Agent({ id: 'a', name: 'a', instructions: '你是使用者的個人助理。用繁體中文回答。', model, tools: builtin });
  a.__setLogger(noopLogger);
  return a;
}
const processor = () => new ToolSearchProcessor({ tools: mcp, search: { topK: 5 } });
const size = (o) => JSON.stringify(o ?? []).length;

// ---------------- 第 1 段：假 LLM ----------------
const llm = await startFakeLlm({ key: 'k', models: ['fake-model'] });
const fakeModel = { id: 'custom/fake-model', url: llm.url, apiKey: 'k' };
try {
  const toolsOf = (r) => (r.body.tools ?? []).map((t) => t.function.name);
  // 1. 一般問題：送出去的工具只有內建＋search_tools、load_tool，沒有 MCP 的
  llm.requests.length = 0;
  await (await agentFor(fakeModel).stream('今天星期幾', { inputProcessors: [processor()], maxSteps: 5 })).consumeStream();
  const r1 = llm.requests.filter((x) => x.body.stream).at(-1);
  const t1 = toolsOf(r1);
  const sizeAll = size(Object.entries({ ...builtin, ...mcp }).map(([k, t]) => [k, t.description]));
  check('1. 平常只送內建工具＋search_tools、load_tool，MCP 工具的說明不送', !t1.some((n) => n.startsWith('notion_')) && t1.includes('search_tools') && t1.includes('load_tool') && t1.includes('getAuthorizedFolders'), { 工具: t1, 工具說明字數: size(r1.body.tools), 全部都送的話約: sizeAll });

  // 2. 搜尋 → 載入 → 使用（用假 LLM 照順序呼叫）
  llm.requests.length = 0;
  calls.length = 0;
  const script = `TOOLCALLS ${JSON.stringify([
    { name: 'search_tools', args: { query: 'echo 回聲' } },
    { name: 'load_tool', args: { toolName: 'notion_echo' } },
    { name: 'notion_echo', args: { text: '你好' } },
  ])}`;
  const s2 = await agentFor(fakeModel).stream(script, { inputProcessors: [processor()], maxSteps: 6 });
  const chunks = [];
  for await (const c of s2.fullStream) if (c.type === 'tool-result') chunks.push({ name: c.payload.toolName, result: JSON.stringify(c.payload.result).slice(0, 120) });
  const steps = llm.requests.filter((x) => x.body.stream).map(toolsOf);
  check('2. search_tools 找得到、load_tool 之後下一步才出現 notion_echo、呼叫成功', chunks[0]?.result.includes('notion_echo') && !steps[1]?.includes('notion_echo') && steps[2]?.includes('notion_echo') && calls.includes('notion_echo'), {
    每一步送出的MCP工具: steps.map((s) => s.filter((n) => n.startsWith('notion_'))),
    工具結果: chunks,
  });
} catch (e) {
  check('第 1 段出錯', false, { message: e.message });
  console.error(e);
} finally {
  await llm.close();
}

// ---------------- 第 2 段：公司的 LLM（加 --real 才跑；只送 2 個問題） ----------------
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
  for (const q of ['今天星期幾？', '請用 Notion 的回聲（echo）工具，把「你好」回傳給我。']) {
    calls.length = 0;
    const used = [];
    let text = '';
    const t0 = Date.now();
    const s = await agentFor(real).stream(q, { inputProcessors: [processor()], maxSteps: 6 });
    for await (const c of s.fullStream) {
      if (c.type === 'tool-call') used.push(`${c.payload.toolName}(${JSON.stringify(c.payload.args).slice(0, 60)})`);
      if (c.type === 'text-delta') text += c.payload.text;
      if (c.type === 'error') used.push('ERROR ' + String(c.payload.error?.message ?? c.payload.error).slice(0, 120));
    }
    console.log(`\n問：${q}\n  工具呼叫：${used.join(' → ') || '（沒有）'}\n  回答：${text.trim().slice(0, 120)}\n  花了 ${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
    if (q.includes('echo')) check('3. gemma 會搜尋 → 載入 → 使用 notion_echo', calls.includes('notion_echo'), { 順序: used });
    else check('3. 一般問題不會去搜尋工具', !used.some((u) => u.startsWith('search_tools')), { 順序: used });
  }
}

console.log(`\n結果：${results.filter(Boolean).length}/${results.length} 通過`);
process.exit(results.every(Boolean) ? 0 : 1);
