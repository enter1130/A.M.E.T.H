// 技術驗證 71：QuickJS（Code mode）大資料當機的原因和解法。不呼叫模型。
//
// 跑法（用 App 的 Electron 當 Node，和 Agent 程序同一個 Node／V8）：
//   $env:ELECTRON_RUN_AS_NODE = '1'; node_modules\electron\dist\electron.exe spikes\71-quickjs-memory\measure.mjs
//
// 每一項都開新的程序跑（當掉後模組不能再用）。
//   記憶體 0   ：預設模組，WASM 記憶體不夠時會長大
//   記憶體 512 ：quickjs-emscripten 的官方選項 wasmMemory，一開始就給 512 MB（initial = maximum，不會長大），
//                再用 Mastra 的官方選項 module 交給 QuickJsCodeModeTransport
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;

if (process.argv[2] === 'one') {
  const { createCodeMode, createTool } = await import('@mastra/core/tools');
  const { QuickJsCodeModeTransport } = await import('@mastra/quickjs');
  const { getQuickJS, newQuickJSWASMModuleFromVariant, newVariant, RELEASE_SYNC } = await import('quickjs-emscripten');
  const { z } = await import('zod');
  const [mem, kb, calls, times] = process.argv.slice(3).map(Number);
  const line = 'SO-00001,2026-02-02,零件,470\n';
  const big = createTool({
    id: 'big',
    description: 'big',
    inputSchema: z.object({ bytes: z.number() }),
    outputSchema: z.object({ text: z.string() }),
    execute: async ({ bytes }) => ({ text: line.repeat(Math.ceil(bytes / Buffer.byteLength(line))) }),
  });
  let wasm;
  if (mem > 0) {
    const pages = (mem * 1024 * 1024) / 65536;
    const wasmMemory = new WebAssembly.Memory({ initial: pages, maximum: pages });
    wasm = await newQuickJSWASMModuleFromVariant(newVariant(RELEASE_SYNC, { wasmMemory }));
  } else wasm = await getQuickJS();
  const rss = () => Math.round(process.memoryUsage().rss / 1e6);
  const 起始 = rss();
  const transport = new QuickJsCodeModeTransport({ memoryLimitMb: 128, stripTypes: (c) => c, module: wasm });
  const { tool } = createCodeMode({ tools: { big }, timeout: 60000 }, transport);
  const code = `const all = []; for (let i = 0; i < ${calls}; i++) { const r = await external_big({ bytes: ${kb * 1000} }); all.push(r.text); }
let sum = 0, rows = 0; for (const t of all) for (const l of t.split('\\n')) { const p = l.split(','); if (p[2] === '零件') { sum += Number(p[3]); rows++; } } return { rows, sum };`;
  const 每次 = [];
  for (let i = 1; i <= times; i++) {
    const t0 = Date.now();
    try {
      const r = await tool.execute(
        { code },
        { abortSignal: new AbortController().signal, observe: { span: (_n, f) => f(), log: () => {} } },
      );
      每次.push({
        毫秒: Date.now() - t0,
        記憶體MB: rss(),
        成功: r.success,
        ...(r.success ? { 列數: r.result.rows } : { 錯誤: `${r.error?.name}: ${r.error?.message}`.slice(0, 120) }),
      });
    } catch (e) {
      每次.push({ 當機: String(e.message ?? e).slice(0, 110) });
      break;
    }
  }
  process.stdout.write('RESULT ' + JSON.stringify({ 起始記憶體MB: 起始, 每次 }) + '\n');
  process.exit(0);
}

// [記憶體 MB（0 = 預設）, 每次結果 KB, 呼叫幾次, 同一個程序連跑幾次]
const cases = [
  [0, 900, 1, 2],
  [0, 900, 3, 2],
  [0, 900, 10, 1],
  [0, 200, 60, 1],
  [0, 5000, 1, 1],
  [512, 900, 10, 2],
  [512, 200, 60, 2],
  [512, 900, 30, 2],
  [512, 5000, 1, 2],
  [512, 20000, 1, 6],
  [512, 40000, 1, 2],
  [512, 80000, 1, 2],
];
const out = { node: process.versions.node, v8: process.versions.v8, electron: process.versions.electron ?? null, 項目: [] };
for (const [mem, kb, calls, times] of cases) {
  const r = spawnSync(process.execPath, [import.meta.filename, 'one', mem, kb, calls, times].map(String), {
    encoding: 'utf8',
    timeout: 120000,
    env: process.env,
  });
  const line = (r.stdout ?? '').split('\n').find((l) => l.startsWith('RESULT '));
  const item = {
    記憶體: mem ? `固定 ${mem} MB` : '預設（會長大）',
    每次結果KB: kb,
    呼叫次數: calls,
    ...(line ? JSON.parse(line.slice(7)) : { 程序: r.error ? `逾時或失敗：${r.error.code}` : `結束碼 ${r.status}` }),
  };
  out.項目.push(item);
  console.log(JSON.stringify(item));
}
fs.writeFileSync(path.join(here, 'out.json'), JSON.stringify(out, null, 2) + '\n');
