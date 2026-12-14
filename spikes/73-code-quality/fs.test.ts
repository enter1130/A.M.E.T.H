// 技術驗證 73：不呼叫模型。Mastra 檔案系統回資料的介面（readdir、stat、grep）在掛載成一棵樹的 Workspace 上能不能用、
// 回的東西長什麼樣（「改成回資料」那個版本的前提）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'vitest';
import { LocalFilesystem, Workspace } from '@mastra/core/workspace';

// 乙版（$env:SPIKE73='乙'）：程式裡的 listFiles、fileStat 真的回資料
it.runIf(process.env.SPIKE73 === '乙')('乙版的 listFiles、fileStat', async () => {
  const { createCodeTools } = await import('@projecta/tools');
  const a = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'spike73-a-')));
  fs.mkdirSync(path.join(a, '一', '二', '三'), { recursive: true });
  fs.writeFileSync(path.join(a, '一', '二', '三', '深.txt'), '內容\n');
  const workspace = new Workspace({ id: 'spike73', mounts: { '/文件': new LocalFilesystem({ basePath: a, instructions: '' }) } });
  const signal = new AbortController().signal;
  const code = (await createCodeTools({ signal, workspace })).execute_typescript as unknown as {
    execute: (i: unknown, c: unknown) => Promise<unknown>;
  };
  const ctx = { abortSignal: signal, workspace, observe: { span: (_n: string, f: () => unknown) => f(), log: () => {} } };
  for (const c of [
    `return await external_listFiles({ path: '/', recursive: true })`,
    `return await external_listFiles({ path: '文件' })`,
    `return await external_listFiles({ path: '.' })`,
    `const l = await external_listFiles({ path: '/文件', recursive: true }); const f = l.files.find(x => x.type === 'file'); return [await external_fileStat({ path: f.path }), (await external_readText({ path: f.path })).text]`,
    `return await external_listFiles({ path: '/沒有' })`,
  ])
    fs.appendFileSync(
      'spikes/73-code-quality/data/乙-tools.txt',
      `${c.slice(0, 70)} → ${JSON.stringify(await code.execute({ code: c }, ctx)).slice(0, 400)}\n`,
    );
  fs.rmSync(a, { recursive: true, force: true });
}, 60_000);

it('檔案系統回資料的介面', async () => {
  const a = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'spike73-a-')));
  const b = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'spike73-b-')));
  fs.mkdirSync(path.join(a, '一', '二', '三', '四'), { recursive: true });
  fs.writeFileSync(path.join(a, '頂層.txt'), '關鍵字\n');
  fs.writeFileSync(path.join(a, '一', '二', '三', '四', '深.txt'), '第一行\n關鍵字在這裡\n關鍵字又一次\n');
  for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(a, '一', `檔${i}.txt`), `內容 ${i}\n關鍵字\n`);
  fs.writeFileSync(path.join(b, '表.csv'), '編號,類別\n1,零件\n');
  const workspace = new Workspace({
    id: 'spike73',
    mounts: {
      '/文件': new LocalFilesystem({ basePath: a, instructions: '' }),
      '/附件': new LocalFilesystem({ basePath: b, readOnly: true, instructions: '' }),
    },
  });
  const f = workspace.filesystem as unknown as {
    readdir(p: string, o?: object): Promise<{ name: string; type: string; size?: number }[]>;
    stat(p: string): Promise<object>;
    grep?(o: object): Promise<{ path: string; matches: object[] }[]>;
    walk?: unknown;
  };
  const rows: Record<string, unknown>[] = [];
  const run = async (what: string, fn: () => Promise<unknown>) => {
    try {
      const v = await fn();
      const list = Array.isArray(v) ? v : undefined;
      rows.push({ 做什麼: what, 結果: '成功', 幾筆: list?.length, 樣本: JSON.stringify(list ? [...list.slice(0, 3), ...list.slice(-2)] : v).slice(0, 600) });
    } catch (e) {
      rows.push({ 做什麼: what, 結果: '失敗', 原因: String((e as Error).message).slice(0, 200) });
    }
  };
  for (const p of ['/', '.', '/文件', '文件', './文件'])
    await run(`readdir ${p}`, () => f.readdir(p));
  await run('readdir /文件 recursive', () => f.readdir('/文件', { recursive: true }));
  await run('readdir / recursive', () => f.readdir('/', { recursive: true }));
  await run('readdir /文件 recursive extension .txt', () => f.readdir('/文件', { recursive: true, extension: '.txt' }));
  await run('stat /文件/頂層.txt', () => f.stat('/文件/頂層.txt'));
  await run('stat /文件', () => f.stat('/文件'));
  rows.push({ 做什麼: '有沒有 grep、walk', grep: typeof f.grep, walk: typeof f.walk });
  if (f.grep) {
    const g = f.grep.bind(f);
    for (const p of ['/', '/文件', '文件'])
      await run(`grep 關鍵字 ${p}`, () => g({ pattern: '關鍵字', path: p, caseSensitive: true, includeHidden: false }));
  }
  const text = (JSON.stringify(rows, null, 2) + '\n').replaceAll(JSON.stringify(a).slice(1, -1), '<a>').replaceAll(JSON.stringify(b).slice(1, -1), '<b>');
  fs.writeFileSync('spikes/73-code-quality/out-fs.json', text);
  console.log(text);
  fs.rmSync(a, { recursive: true, force: true });
  fs.rmSync(b, { recursive: true, force: true });
}, 120_000);
