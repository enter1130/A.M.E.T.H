// 技術驗證 71：試算表形狀的資料（一列一個物件）、記憶體上限、程序實際佔用。不呼叫模型。
// 用法：<electron 當 Node 或 utilityProcess> shape.mjs <記憶體 MB，0 = 預設> <項目> <數量>
//   項目 rows：工具回傳 N 列、每列 13 欄的物件（readTable 的形狀）
//   項目 flat：程式自己配置 N 個 1 MB 的 Uint8Array（看 128 MB 上限會不會擋）
//   項目 idle：只建立模組，不跑程式（看一開始佔多少）
import { execSync } from 'node:child_process';
import { createCodeMode, createTool } from '@mastra/core/tools';
import { QuickJsCodeModeTransport } from '@mastra/quickjs';
import { getQuickJS, newQuickJSWASMModuleFromVariant, newVariant, RELEASE_SYNC } from 'quickjs-emscripten';
import { z } from 'zod';

const [mem, what, n] = [Number(process.argv[2]), process.argv[3], Number(process.argv[4])];
const say = (o) => process.stdout.write('RESULT ' + JSON.stringify(o) + '\n');
/** 程序實際向系統要的記憶體（Private Bytes）和目前在用的（Working Set） */
const usage = () => {
  const out = execSync(
    `powershell -NoProfile -Command "$p = Get-Process -Id ${process.pid}; [int]($p.PrivateMemorySize64/1MB); [int]($p.WorkingSet64/1MB)"`,
    { encoding: 'utf8' },
  )
    .trim()
    .split(/\s+/)
    .map(Number);
  return { 要來的MB: out[0], 在用的MB: out[1] };
};

const rows = createTool({
  id: 'rows',
  description: 'rows',
  inputSchema: z.object({ count: z.number() }),
  outputSchema: z.object({ rows: z.array(z.record(z.string(), z.unknown())) }),
  execute: async ({ count }) => ({
    rows: Array.from({ length: count }, (_, i) => ({
      單號: `SO-${String(i).padStart(6, '0')}`,
      日期: '2026-02-02',
      客戶: '客戶名稱有限公司',
      品名: '零件與耗材一批',
      數量: (i % 9) + 1,
      單價: 470,
      金額: ((i % 9) + 1) * 470,
      狀態: i % 31 === 0 ? '未結' : '已結',
      業務: '業務員',
      備註: '這是一段備註文字，用來讓每一列大約和真的試算表一樣長',
      建立: '2026-02-02 09:30',
      更新: '2026-02-03 17:45',
      類別: '零件',
    })),
  }),
});

const before = usage();
let wasm;
if (mem > 0) {
  const pages = (mem * 1024 * 1024) / 65536;
  wasm = await newQuickJSWASMModuleFromVariant(
    newVariant(RELEASE_SYNC, { wasmMemory: new WebAssembly.Memory({ initial: pages, maximum: pages }) }),
  );
} else wasm = await getQuickJS();
const ready = usage();
if (what === 'idle') {
  say({ 建立模組前: before, 建立模組後: ready });
  process.exit(0);
}
const { tool } = createCodeMode(
  { tools: { rows }, timeout: 60000 },
  new QuickJsCodeModeTransport({ memoryLimitMb: 128, stripTypes: (c) => c, module: wasm }),
);
const code =
  what === 'rows'
    ? `const r = await external_rows({ count: ${n} }); let sum = 0, open = 0; for (const x of r.rows) { sum += x.金額; if (x.狀態 === '未結') open++; } return { rows: r.rows.length, sum, open };`
    : `await external_rows({ count: 1 }); const a = []; for (let i = 0; i < ${n}; i++) { const b = new Uint8Array(1e6); b.fill(i % 250); a.push(b); } return a.length;`;
const t0 = Date.now();
try {
  const r = await tool.execute(
    { code },
    { abortSignal: new AbortController().signal, observe: { span: (_n, f) => f(), log: () => {} } },
  );
  say({
    毫秒: Date.now() - t0,
    成功: r.success,
    ...(r.success ? { 結果: r.result } : { 錯誤: `${r.error?.name}: ${r.error?.message}`.slice(0, 120) }),
    建立模組後: ready,
    跑完後: usage(),
  });
} catch (e) {
  say({ 當機: String(e.message ?? e).slice(0, 110) });
}
process.exit(0);
