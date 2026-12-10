// 技術驗證 71：用完之後記憶體能不能還給系統？每次重新建立模組要多久？不呼叫模型。
// 跑法：$env:ELECTRON_RUN_AS_NODE = '1'; node_modules\electron\dist\electron.exe --expose-gc spikes\71-quickjs-memory\release.mjs
import { execSync } from 'node:child_process';
import { createCodeMode, createTool } from '@mastra/core/tools';
import { QuickJsCodeModeTransport } from '@mastra/quickjs';
import { newQuickJSWASMModuleFromVariant, newVariant, RELEASE_SYNC } from 'quickjs-emscripten';
import { z } from 'zod';

const usage = () => {
  const out = execSync(
    `powershell -NoProfile -Command "$p = Get-Process -Id ${process.pid}; [int]($p.PrivateMemorySize64/1MB); [int]($p.WorkingSet64/1MB)"`,
    { encoding: 'utf8' },
  )
    .trim()
    .split(/\s+/)
    .map(Number);
  return `向系統要的 ${out[0]} MB、在用的 ${out[1]} MB`;
};
const line = 'SO-00001,2026-02-02,零件,470\n';
const big = createTool({
  id: 'big',
  description: 'big',
  inputSchema: z.object({ bytes: z.number() }),
  outputSchema: z.object({ text: z.string() }),
  execute: async ({ bytes }) => ({ text: line.repeat(Math.ceil(bytes / Buffer.byteLength(line))) }),
});
const ctx = () => ({ abortSignal: new AbortController().signal, observe: { span: (_n, f) => f(), log: () => {} } });
const pages = (256 * 1024 * 1024) / 65536;
/** 建立模組、跑一次 20 MB，然後什麼都不留 */
const once = async () => {
  const t0 = Date.now();
  const wasm = await newQuickJSWASMModuleFromVariant(
    newVariant(RELEASE_SYNC, { wasmMemory: new WebAssembly.Memory({ initial: pages, maximum: pages }) }),
  );
  const built = Date.now() - t0;
  const { tool } = createCodeMode(
    { tools: { big }, timeout: 60000 },
    new QuickJsCodeModeTransport({ memoryLimitMb: 128, stripTypes: (c) => c, module: wasm }),
  );
  const r = await tool.execute({ code: `const r = await external_big({ bytes: 20e6 }); return r.text.length;` }, ctx());
  return { built, ok: r.success };
};
const settle = async () => {
  for (let i = 0; i < 3; i++) {
    globalThis.gc?.();
    await new Promise((r) => setTimeout(r, 300));
  }
};

console.log('一開始', usage());
for (let i = 1; i <= 4; i++) {
  const r = await once();
  console.log(`第 ${i} 次：建立模組 ${r.built} ms，成功 ${r.ok}，剛跑完`, usage());
  await settle();
  console.log(`第 ${i} 次：丟掉模組、回收之後`, usage());
}
process.exit(0);
