// 技術驗證 26 第 4 部分：⑥ 依修改日期找檔案（Mastra 沒有這種搜尋，看 gemma 用 list_files + file_stat 做不做得到）
// /下載 放 8 個檔案，修改時間不同；問「找出下載資料夾裡上個月修改過的 PDF」（今天 2026-12-04 → 11 月）
// 答案：發票-A.pdf、發票-B.pdf、合約.pdf（11 月）；不算：發票-舊.pdf（10 月）、報價.pdf（12 月）、筆記.txt（11 月但不是 PDF）
// 執行：在專案根目錄 node spikes/26-unified-workspace/gemma-date.mjs
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire(process.cwd() + '/packages/core/package.json');
const load = (m) => import(pathToFileURL(req.resolve(m)).href);
const { Agent } = await load('@mastra/core/agent');
const { LocalFilesystem, Workspace, WORKSPACE_TOOLS } = await load('@mastra/core/workspace');
const { noopLogger } = await load('@mastra/core/logger');

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const model = { id: `custom/${env.MODEL_ID.replace(/^custom\//, '')}`, url: env.MODEL_URL, apiKey: env.API_KEY };

const dl = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ws26d-')), '下載');
fs.mkdirSync(path.join(dl, '工作'), { recursive: true });
const files = [
  ['發票-A.pdf', '2026-11-03'],
  ['發票-B.pdf', '2026-11-21'],
  ['工作/合約.pdf', '2026-11-28'],
  ['發票-舊.pdf', '2026-10-15'],
  ['報價.pdf', '2026-12-02'],
  ['筆記.txt', '2026-11-10'],
  ['照片.jpg', '2026-11-12'],
  ['工作/簡報.pptx', '2026-09-30'],
];
for (const [f, d] of files) {
  const p = path.join(dl, f);
  fs.writeFileSync(p, 'x');
  const t = new Date(d + 'T10:00:00+08:00');
  fs.utimesSync(p, t, t);
}

const R = WORKSPACE_TOOLS.FILESYSTEM;
const workspace = new Workspace({
  id: 'files',
  name: '檔案',
  mounts: { '/下載': new LocalFilesystem({ basePath: dl, instructions: '' }) },
  tools: {
    enabled: false,
    [R.READ_FILE]: { enabled: true, mediaTypes: false },
    [R.LIST_FILES]: { enabled: true },
    [R.FILE_STAT]: { enabled: true },
    [R.GREP]: { enabled: true },
  },
});
const agent = new Agent({
  id: 'app',
  name: 'app',
  instructions: '你是使用者的個人助理。用繁體中文（台灣用語）回答，除非使用者用其他語言。回答簡潔、有條理。',
  model,
  workspace,
});
agent.__setLogger?.(noopLogger);

const t0 = Date.now();
const ctx = `（App 附上的資訊，不是使用者說的）現在時間：${new Intl.DateTimeFormat('zh-TW', { dateStyle: 'full', timeStyle: 'short' }).format(new Date())}（時區 Asia/Taipei）。`;
const r = await agent.generate('找出下載資料夾裡上個月修改過的 PDF', {
  context: [{ role: 'user', content: ctx }],
  maxSteps: 20,
});
const tools = (r.steps ?? []).flatMap((s) => s.toolCalls ?? []).map((c) => {
  const p = c.payload ?? c;
  return `${p.toolName}(${JSON.stringify(p.args ?? p.input).slice(0, 120)})`;
});
const want = ['發票-A.pdf', '發票-B.pdf', '合約.pdf'];
const wrong = ['發票-舊.pdf', '報價.pdf', '筆記.txt'];
const ok = want.map((w) => (r.text.includes(w) ? '✓' : '✗') + w).join(' ') + ' | 不該有：' + wrong.map((w) => (r.text.includes(w) ? '✗' : '✓') + w).join(' ');
console.log(`[⑥] ${ok}\n  回答：${r.text.trim().replace(/\n+/g, ' ').slice(0, 500)}`);
console.log(`  步數 ${r.steps?.length}、${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
for (const c of tools) console.log('  工具：' + c);
fs.writeFileSync(
  'spikes/26-unified-workspace/out-gemma-date.json',
  JSON.stringify({ ok, steps: r.steps?.length, tools, text: r.text }, null, 2),
);
