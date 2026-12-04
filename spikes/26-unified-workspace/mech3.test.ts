// 技術驗證 26 第 5 部分（機制，假 LLM）：實作 09 §24 時補測
//   授權資料夾被刪掉了（或隨身碟拔掉）還掛著：LocalFilesystem.init() 會 mkdir(basePath, recursive)，
//   Mastra 會不會自己呼叫 init，把使用者刪掉的資料夾又建回來？
// 執行：PowerShell，在專案根目錄 npx vitest run -c spikes/26-unified-workspace/vitest.config.ts mech3
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { LocalFilesystem, Workspace } from '@mastra/core/workspace';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakeLlm } from '../../packages/shared/src/node/fake-llm.js';

const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync('spikes/26-unified-workspace/out-mech3.json', JSON.stringify(out, null, 2)));

let llm: Awaited<ReturnType<typeof startFakeLlm>>;
let root: string;
beforeAll(async () => {
  llm = await startFakeLlm({ key: 'k', models: ['fake-model'] });
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike26c-'));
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

describe('技術驗證 26 第 5 部分', { timeout: 60_000 }, () => {
  it('掛著不存在的資料夾：Agent 用工具時會不會建回來', async () => {
    const ok = path.join(root, '文件');
    const gone = path.join(root, '已刪除');
    fs.mkdirSync(ok);
    fs.writeFileSync(path.join(ok, 'a.txt'), 'A');
    const ws = new Workspace({
      id: 'gone',
      mounts: {
        '/文件': new LocalFilesystem({ basePath: ok, instructions: '' }),
        '/已刪除': new LocalFilesystem({ basePath: gone, instructions: '' }),
      },
    });
    const r = await runTools(ws, [
      { name: 'mastra_workspace_list_files', args: { path: '/' } },
      { name: 'mastra_workspace_list_files', args: { path: '/已刪除' } },
      { name: 'mastra_workspace_read_file', args: { path: '/文件/a.txt' } },
    ]);
    out.gone = { results: r, recreated: fs.existsSync(gone), status: (ws.filesystem as { status?: string }).status };
    expect(r).toHaveLength(3);
  });

  it('明確呼叫 workspace.init()：會不會建回來', async () => {
    const gone = path.join(root, '已刪除2');
    const ws = new Workspace({ id: 'gone2', mounts: { '/已刪除2': new LocalFilesystem({ basePath: gone, instructions: '' }) } });
    await ws.init();
    out.explicitInit = { recreated: fs.existsSync(gone) };
    expect(true).toBe(true);
  });
});
