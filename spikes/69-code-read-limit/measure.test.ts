// 技術驗證 69：計算（Code mode）裡回整份文字的工具，大小上限怎麼做（不呼叫模型，只量 Mastra 的機制）
// 1. 現在的工具回的結果有多大（讀表讀使用者的試算表、文字檔）
// 2. Mastra 原生的 maxResultBytes：超過時這次計算的結果是什麼（模型收到的）；程式接不接得到
// 3. 不設上限：QuickJS 128 MB 下，工具回多大的文字還處理得了、要多久
// 4. 工具自己檢查大小丟錯：這次計算的結果是什麼
// 執行：PowerShell，專案根目錄 $env:FILE='<xlsx 路徑>'; npx vitest run -c spikes/69-code-read-limit/vitest.config.ts
import fs from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { it } from 'vitest';
import { createCodeMode, createTool } from '@mastra/core/tools';
import { QuickJsCodeModeTransport } from '@mastra/quickjs';
import { z } from 'zod';
import { readTable } from '../../packages/tools/src/table.js';

const DIR = 'spikes/69-code-read-limit';
const FILE = String(process.env.FILE ?? '');
const out: Record<string, unknown> = {};

const big = createTool({
  id: 'big',
  description: '回指定大小的文字',
  inputSchema: z.object({ bytes: z.number() }),
  outputSchema: z.object({ text: z.string() }),
  execute: async ({ bytes }) => {
    const line = 'SO-00001,2026-02-02,零件,470\n';
    return { text: line.repeat(Math.ceil(bytes / Buffer.byteLength(line))) };
  },
});
const checked = createTool({
  id: 'checked',
  description: '太大就丟錯',
  inputSchema: z.object({ bytes: z.number() }),
  outputSchema: z.object({ text: z.string() }),
  execute: async ({ bytes }) => {
    if (bytes > 1_000_000) throw new Error(`檔案太大（${(bytes / 1_000_000).toFixed(1)} MB，上限 1 MB）：/x/大檔.csv`);
    return { text: 'ok' };
  },
});
const make = (limits: Record<string, unknown>) =>
  createCodeMode(
    { tools: { big, checked }, timeout: 60_000, ...limits },
    new QuickJsCodeModeTransport({ ...(process.env.MEM === "none" ? {} : { memoryLimitMb: Number(process.env.MEM ?? 128) }), ...(process.env.STACK ? { maxStackSizeBytes: Number(process.env.STACK) } : {}), stripTypes: (c) => stripTypeScriptTypes(c) }),
  ).tool as unknown as { execute: (i: unknown, c: unknown) => Promise<unknown> };
const ctx = () => ({
  abortSignal: new AbortController().signal,
  observe: { span: (_n: string, f: () => unknown) => f(), log: () => {} },
});
const run = async (tool: ReturnType<typeof make>, code: string) => {
  const t0 = Date.now();
  let r: unknown;
  try {
    r = await tool.execute({ code }, ctx());
  } catch (e) {
    r = { 丟錯: String((e as Error).message ?? e), name: (e as Error).name };
  }
  return { 毫秒: Date.now() - t0, 結果: JSON.parse(JSON.stringify(r).slice(0, 600).replace(/[^}\]"]*$/, '') || '{}', (_k, v) => v) };
};
const safe = async (tool: ReturnType<typeof make>, code: string) => {
  const t0 = Date.now();
  try {
    const r = await tool.execute({ code }, ctx());
    return { 毫秒: Date.now() - t0, 結果: JSON.stringify(r).slice(0, 500) };
  } catch (e) {
    return { 毫秒: Date.now() - t0, 丟錯: `${(e as Error).name}: ${String((e as Error).message ?? e).slice(0, 400)}` };
  }
};
void run;

it('大小上限', async () => {
  // 1
  if (FILE && fs.existsSync(FILE)) {
    const t = await readTable(FILE);
    out['1 讀表的結果'] = {
      xlsx位元組: fs.statSync(FILE).size,
      結果位元組: Buffer.byteLength(JSON.stringify(t)),
      列數: t.sheets.map((s) => s.rows.length),
    };
  }
  // 2
  const limited = make({ maxResultBytes: 1_000_000 });
  // SKIP2=1：不跑這一項，看第 3 項的當掉是不是它造成的
  if (!process.env.SKIP2)
    out['2 maxResultBytes 1 MB'] = {
    沒超過: await safe(limited, `const r = await external_big({ bytes: 500000 }); return r.text.length;`),
    超過: await safe(limited, `const r = await external_big({ bytes: 2000000 }); return r.text.length;`),
    超過但程式接住: await safe(
      limited,
      `try { const r = await external_big({ bytes: 2000000 }); return r.text.length; } catch (e) { return '接到：' + String(e.message ?? e); }`,
    ),
  };
  // 3
  const free = make({});
  const sizes: Record<string, unknown> = {};
  for (const mb of process.env.SIZES ? process.env.SIZES.split(",").map(Number) : [1, 5, 10, 20, 40, 80]) {
    // PROG：len 只拿長度；local 不呼叫工具，程式自己產生同樣大的文字再切行；沒給就是呼叫工具再切行加總
    const body = `let sum = 0; for (const l of text.split('\\n')) { const p = l.split(','); if (p[2] === '零件') sum += Number(p[3]); }`;
    const code =
      process.env.PROG === 'len'
        ? `const r = await external_big({ bytes: ${mb * 1_000_000} }); return r.text.length;`
        : process.env.PROG === 'local'
          ? `const text = 'SO-00001,2026-02-02,零件,470\\n'.repeat(${Math.ceil((mb * 1_000_000) / 33)}); ${body} return { chars: text.length, sum };`
          : `const r = await external_big({ bytes: ${mb * 1_000_000} }); const text = r.text; ${body} return { chars: text.length, sum };`;
    sizes[`${mb} MB`] = await safe(free, code);
  }
  out['3 不設上限'] = sizes;
  // 3b 找出從多大開始出錯、跟程式做什麼有沒有關係（只拿長度；切行加總）
  const edge: Record<string, unknown> = {};
  for (const mb of [1.5, 2, 3, 4, 5]) {
    edge[`${mb} MB 只拿長度`] = await safe(free, `const r = await external_big({ bytes: ${mb * 1_000_000} }); return r.text.length;`);
    edge[`${mb} MB 切行加總`] = await safe(
      free,
      `const r = await external_big({ bytes: ${mb * 1_000_000} });
       let sum = 0; for (const l of r.text.split('\\n')) { const p = l.split(','); if (p[2] === '零件') sum += Number(p[3]); }
       return sum;`,
    );
  }
  edge['出錯之後再跑一次小的'] = await safe(free, `const r = await external_big({ bytes: 1000 }); return r.text.length;`);
  out['3b 邊界'] = edge;
  // 3c 同樣 5 MB、同樣切行加總，只差回傳的東西和有沒有留著切出來的陣列
  const LOOP = `let sum = 0; for (const l of r.text.split('\\n')) { const p = l.split(','); if (p[2] === '零件') sum += Number(p[3]); }`;
  const shape: Record<string, unknown> = {};
  for (const [k, code] of [
    ['回數字', `const r = await external_big({ bytes: 5000000 }); ${LOOP} return sum;`],
    ['回物件（含長度）', `const r = await external_big({ bytes: 5000000 }); ${LOOP} return { chars: r.text.length, sum };`],
    ['回物件（不含長度）', `const r = await external_big({ bytes: 5000000 }); ${LOOP} return { sum };`],
    ['先留著全部的列再算', `const r = await external_big({ bytes: 5000000 }); const lines = r.text.split('\\n'); let sum = 0; for (const l of lines) { const p = l.split(','); if (p[2] === '零件') sum += Number(p[3]); } return { n: lines.length, sum };`],
    ['回數字（再一次）', `const r = await external_big({ bytes: 5000000 }); ${LOOP} return sum;`],
  ] as const)
    shape[k] = await safe(make({}), code);
  out['3c 回傳的東西'] = shape;
  // 3d 同一個工具連續跑：前一次的大小有沒有影響
  const seq: Record<string, unknown> = {};
  const prog = (mb: number) => `const r = await external_big({ bytes: ${mb * 1_000_000} }); ${LOOP} return sum;`;
  for (const order of [[1, 5], [5, 1, 5], [1, 2, 3, 4, 5], [1, 3], [1, 2], [2, 5]]) {
    const t = make({});
    const r: string[] = [];
    for (const mb of order) {
      const x = await safe(t, prog(mb));
      r.push(`${mb} MB：${x.丟錯 ? '當掉' : (x.結果 ?? '').slice(0, 40)}`);
    }
    seq[order.join('→')] = r;
  }
  out['3d 連續跑'] = seq;
  // 4
  out['4 工具自己丟錯'] = {
    沒接: await safe(free, `const r = await external_checked({ bytes: 2000000 }); return r.text;`),
    接住: await safe(
      free,
      `try { await external_checked({ bytes: 2000000 }); } catch (e) { return '接到：' + String(e.message ?? e); }`,
    ),
  };
  fs.writeFileSync(`${DIR}/out.json`, `${JSON.stringify(out, null, 2)}\n`);
}, 600_000);
