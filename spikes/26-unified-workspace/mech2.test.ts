// 技術驗證 26 第 4 部分（機制，假 LLM）：09 §24 確認後、寫程式前的補測
//   ⑧ read_file 一次讀多少：預設 vs maxOutputTokens 10,000，2 萬字的中文檔案一次讀得完嗎
//   ③ 搬移、複製：Workspace 的 filesystem（mounts 組成的 CompositeFilesystem）的 moveFile / copyFile，
//      同一個資料夾內、跨資料夾；檔案、整個資料夾
// 執行：PowerShell，在專案根目錄 npx vitest run -c spikes/26-unified-workspace/vitest.config.ts mech2
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { LocalFilesystem, Workspace, WORKSPACE_TOOLS } from '@mastra/core/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakeLlm } from '../../packages/shared/src/node/fake-llm.js';

const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync('spikes/26-unified-workspace/out-mech2.json', JSON.stringify(out, null, 2)));

let llm: Awaited<ReturnType<typeof startFakeLlm>>;
let root: string;
beforeAll(async () => {
  llm = await startFakeLlm({ key: 'k', models: ['fake-model'] });
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike26b-'));
});
afterAll(async () => {
  await llm?.close();
});

type Chunk = { type: string; payload?: Record<string, unknown> };
async function runTools(ws: Workspace, list: { name: string; args: unknown }[]) {
  const agent = new Agent({
    id: 'a',
    name: 'a',
    instructions: 'x',
    model: { id: 'custom/fake-model', url: llm.url, apiKey: 'k' } as never,
    workspace: ws,
  });
  agent.__setLogger(noopLogger);
  const s = await agent.stream(`TOOLCALLS ${JSON.stringify(list)}`, { maxSteps: list.length + 2 } as never);
  const results: unknown[] = [];
  for await (const c of (s as unknown as { fullStream: AsyncIterable<Chunk> }).fullStream)
    if (c.type === 'tool-result') results.push(c.payload?.result);
    else if (c.type === 'tool-error') results.push({ thrown: String(c.payload?.error) });
  return results;
}

describe('技術驗證 26 第 4 部分', { timeout: 60_000 }, () => {
  it('⑧ read_file 一次讀多少（2 萬字中文、400 行）', async () => {
    const dir = path.join(root, 'read');
    fs.mkdirSync(dir);
    const lines = Array.from({ length: 400 }, (_, i) => `第 ${i + 1} 行　照公司規章辦理加班申請，主管核准後送人資。`.padEnd(48, '。'));
    lines[399] = '最後一行（NEEDLE-END）';
    fs.writeFileSync(path.join(dir, '規章.txt'), lines.join('\n'));
    const chars = lines.join('\n').length;
    const R = WORKSPACE_TOOLS.FILESYSTEM.READ_FILE;
    const mk = (cfg: Record<string, unknown>) =>
      new Workspace({
        id: 'r' + Math.random(),
        mounts: { '/下載': new LocalFilesystem({ basePath: dir, instructions: '' }) },
        tools: { enabled: false, [R]: { enabled: true, mediaTypes: false, ...cfg } as never },
      });
    const summary = (r: unknown) => {
      const t = typeof r === 'string' ? r : JSON.stringify(r);
      const shown = (t.match(/^\s*\d+→/gm) ?? []).length;
      return { 字數: t.length, 顯示幾行: shown, 讀到最後: t.includes('NEEDLE-END'), 結尾: t.slice(-200) };
    };
    const [def] = await runTools(mk({}), [{ name: R, args: { path: '/下載/規章.txt' } }]);
    const [big] = await runTools(mk({ maxOutputTokens: 10_000 }), [{ name: R, args: { path: '/下載/規章.txt' } }]);
    out['⑧'] = { 檔案字數: chars, 預設: summary(def), 上限10000: summary(big) };
    console.log(JSON.stringify(out['⑧'], null, 1));
  });

  it('③ 搬移、複製：同一個資料夾內、跨資料夾；檔案、整個資料夾', async () => {
    const a = path.join(root, 'A');
    const b = path.join(root, 'B');
    for (const d of [path.join(a, '專案', '子'), b]) fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(a, '發票1.pdf'), 'pdf1');
    fs.writeFileSync(path.join(a, '發票2.pdf'), 'pdf2');
    fs.writeFileSync(path.join(a, '專案', 'readme.md'), '# r');
    fs.writeFileSync(path.join(a, '專案', '子', 'x.txt'), 'x');
    const ws = new Workspace({
      id: 'mv',
      mounts: {
        '/下載': new LocalFilesystem({ basePath: a, instructions: '' }),
        '/文件': new LocalFilesystem({ basePath: b, instructions: '' }),
      },
    });
    const fsx = ws.filesystem as unknown as {
      moveFile: (s: string, d: string, o?: unknown) => Promise<void>;
      copyFile: (s: string, d: string, o?: unknown) => Promise<void>;
      constructor: { name: string };
    };
    const tryDo = async (label: string, f: () => Promise<void>) => {
      try {
        await f();
        return `${label}：✓`;
      } catch (e) {
        return `${label}：✗ ${String(e).slice(0, 160)}`;
      }
    };
    const r = [
      `filesystem 是 ${fsx?.constructor?.name}`,
      await tryDo('同資料夾搬檔案', () => fsx.moveFile('/下載/發票1.pdf', '/下載/發票-11月.pdf')),
      await tryDo('跨資料夾搬檔案', () => fsx.moveFile('/下載/發票2.pdf', '/文件/發票2.pdf')),
      await tryDo('跨資料夾複製整個資料夾', () => fsx.copyFile('/下載/專案', '/文件/專案-複製')),
      await tryDo('同資料夾搬整個資料夾', () => fsx.moveFile('/下載/專案', '/下載/專案改名')),
      await tryDo('跨資料夾搬整個資料夾', () => fsx.moveFile('/下載/專案改名', '/文件/專案')),
      // LocalFilesystem.copyFile 的 recursive（原始碼有、文件沒寫）
      await tryDo('同資料夾複製整個資料夾（recursive）', () =>
        fsx.copyFile('/下載/專案改名', '/下載/專案-複製', { recursive: true }),
      ),
      await tryDo('跨資料夾複製整個資料夾（recursive）', () =>
        fsx.copyFile('/下載/專案改名', '/文件/專案-複製', { recursive: true }),
      ),
    ];
    const tree = (d: string): string[] =>
      fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? [e.name + '/', ...tree(path.join(d, e.name)).map((x) => e.name + '/' + x)] : [e.name],
      );
    out['③'] = { 結果: r, 下載: tree(a), 文件: tree(b) };
    console.log(JSON.stringify(out['③'], null, 1));
    expect(r.length).toBe(8);
  });
});
