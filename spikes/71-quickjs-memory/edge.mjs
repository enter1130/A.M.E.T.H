// 技術驗證 71 的邊界：固定 512 MB 記憶體下，① 記憶體不足之後同一個模組還能不能用 ② 兩個程式同時跑 ③ 逾時
// 跑法同 measure.mjs（Electron 當 Node）。不呼叫模型。
import { createCodeMode, createTool } from '@mastra/core/tools';
import { QuickJsCodeModeTransport } from '@mastra/quickjs';
import { newQuickJSWASMModuleFromVariant, newVariant, RELEASE_SYNC } from 'quickjs-emscripten';
import { z } from 'zod';

const line = 'SO-00001,2026-02-02,零件,470\n';
const big = createTool({
  id: 'big',
  description: 'big',
  inputSchema: z.object({ bytes: z.number() }),
  outputSchema: z.object({ text: z.string() }),
  execute: async ({ bytes }) => ({ text: line.repeat(Math.ceil(bytes / Buffer.byteLength(line))) }),
});
const pages = (512 * 1024 * 1024) / 65536;
const wasm = await newQuickJSWASMModuleFromVariant(
  newVariant(RELEASE_SYNC, { wasmMemory: new WebAssembly.Memory({ initial: pages, maximum: pages }) }),
);
const make = (timeout) =>
  createCodeMode(
    { tools: { big }, timeout },
    new QuickJsCodeModeTransport({ memoryLimitMb: 128, stripTypes: (c) => c, module: wasm }),
  ).tool;
const ctx = () => ({ abortSignal: new AbortController().signal, observe: { span: (_n, f) => f(), log: () => {} } });
const read = (mb) => `const r = await external_big({ bytes: ${mb * 1e6} }); return r.text.length;`;
const show = (name, r) =>
  console.log(name, r.success ? `成功 ${JSON.stringify(r.result)}` : `失敗 ${r.error?.name}: ${r.error?.message}`.slice(0, 140));
const run = async (name, fn) => {
  try {
    show(name, await fn());
  } catch (e) {
    console.log(name, '當機', String(e.message ?? e).slice(0, 140));
  }
};

const tool = make(60000);
await run('1a 80 MB（超過 128 MB 上限）', () => tool.execute({ code: read(80) }, ctx()));
await run('1b 接著 5 MB', () => tool.execute({ code: read(5) }, ctx()));
await run('1c 程式自己造 200 MB', () =>
  tool.execute({ code: `const a = []; for (let i = 0; i < 200; i++) a.push('x'.repeat(1e6) + i); return a.length;` }, ctx()));
await run('1d 接著 20 MB', () => tool.execute({ code: read(20) }, ctx()));
const both = await Promise.allSettled([tool.execute({ code: read(20) }, ctx()), tool.execute({ code: read(20) }, ctx())]);
both.forEach((b, i) =>
  b.status === 'fulfilled' ? show(`2 同時跑 ${i + 1}`, b.value) : console.log(`2 同時跑 ${i + 1} 當機`, String(b.reason).slice(0, 140)),
);
await run('3a 無窮迴圈（逾時 2 秒）', () => make(2000).execute({ code: `await external_big({ bytes: 5e6 }); while (true) {}` }, ctx()));
await run('3b 接著 5 MB', () => tool.execute({ code: read(5) }, ctx()));
for (let i = 0; i < 20; i++) await tool.execute({ code: read(20) }, ctx());
await run('4 連跑 20 次 20 MB 之後再一次', () => tool.execute({ code: read(20) }, ctx()));
console.log('結束時記憶體', Math.round(process.memoryUsage().rss / 1e6), 'MB');
process.exit(0);
