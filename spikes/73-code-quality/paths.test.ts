// 技術驗證 73：不呼叫模型。掛載成一棵樹的 Workspace（跟 App 一樣），列出檔案、搜尋、檔案資訊各種路徑寫法會不會成功
// （Mastra 的說明範例是 { path: "." }；使用者試用時模型在程式裡這樣寫失敗「找不到：.」）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'vitest';
import { createWorkspaceTools, LocalFilesystem, Workspace } from '@mastra/core/workspace';
import { createCodeTools } from '@projecta/tools';

it('路徑寫法', async () => {
  const a = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'spike73-a-')));
  const b = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'spike73-b-')));
  fs.mkdirSync(path.join(a, '子資料夾'));
  fs.writeFileSync(path.join(a, '子資料夾', '報告.txt'), '第一行\n關鍵字在這裡\n');
  fs.writeFileSync(path.join(b, '表.csv'), '編號,類別\n1,零件\n');
  const workspace = new Workspace({
    id: 'spike73',
    mounts: {
      '/文件': new LocalFilesystem({ basePath: a, instructions: '' }),
      '/附件': new LocalFilesystem({ basePath: b, readOnly: true, instructions: '' }),
    },
  });
  const signal = new AbortController().signal;
  const ctx = { abortSignal: signal, workspace, observe: { span: (_n: string, f: () => unknown) => f(), log: () => {} } };
  const short = (v: unknown) => String(typeof v === 'string' ? v : JSON.stringify(v)).replace(/\s+/g, ' ').slice(0, 110);

  // 外面直接呼叫（模型一步一步用的那種）
  const outer = (await createWorkspaceTools(workspace as never)) as Record<string, { execute: (i: unknown, c: unknown) => Promise<unknown> }>;
  const rows: Record<string, string>[] = [];
  const tryOuter = async (tool: string, input: unknown) => {
    try {
      return '成功：' + short(await outer[tool]!.execute(input, ctx));
    } catch (e) {
      return '失敗：' + short((e as Error).message);
    }
  };
  // 程式裡呼叫
  const code = (await createCodeTools({ signal, workspace })).execute_typescript as unknown as {
    execute: (i: unknown, c: unknown) => Promise<{ success: boolean; result?: unknown; error?: { message: string } }>;
  };
  const tryCode = async (fn: string, input: unknown) => {
    const r = await code.execute(
      { code: `try { return '成功：' + String(await external_${fn}(${JSON.stringify(input)})) } catch (e) { return '失敗：' + String(e.message ?? e) }` },
      ctx,
    );
    return r.success ? short(r.result) : '整段失敗：' + short(r.error?.message);
  };
  const cases: [string, unknown][] = [
    ['mastra_workspace_list_files', {}],
    ['mastra_workspace_list_files', { path: '.' }],
    ['mastra_workspace_list_files', { path: '/' }],
    ['mastra_workspace_list_files', { path: '/文件' }],
    ['mastra_workspace_list_files', { path: '文件' }],
    ['mastra_workspace_list_files', { path: './文件' }],
    ['mastra_workspace_list_files', { path: '.', pattern: '**/*.txt' }],
    ['mastra_workspace_list_files', { pattern: '**/*.txt' }],
    ['mastra_workspace_grep', { pattern: '關鍵字' }],
    ['mastra_workspace_grep', { pattern: '關鍵字', path: '.' }],
    ['mastra_workspace_grep', { pattern: '關鍵字', path: '/文件' }],
    ['mastra_workspace_grep', { pattern: '關鍵字', path: '文件' }],
    ['mastra_workspace_file_stat', { path: '/文件/子資料夾/報告.txt' }],
    ['mastra_workspace_file_stat', { path: '文件/子資料夾/報告.txt' }],
    ['mastra_workspace_file_stat', { path: '.' }],
  ];
  for (const [tool, input] of cases)
    rows.push({ 工具: tool.replace('mastra_workspace_', ''), 參數: JSON.stringify(input), 外面: await tryOuter(tool, input), 程式裡: await tryCode(tool, input) });
  for (const p of ['/附件/表.csv', '附件/表.csv', './附件/表.csv'])
    rows.push({ 工具: 'readText', 參數: p, 外面: '（只在程式裡）', 程式裡: await tryCode('readText', { path: p }) });
  fs.writeFileSync('spikes/73-code-quality/out-paths.json', JSON.stringify(rows, null, 2).replaceAll(a, '<a>').replaceAll(b, '<b>') + '\n');
  for (const r of rows) console.log('ROW', JSON.stringify(r).replaceAll(a, '<a>').replaceAll(b, '<b>'));
}, 120_000);
