// 技術驗證 26 第 1 部分（機制，假 LLM，不用公司的伺服器）：附件和本機檔案整合成一個 Mastra Workspace
// 一個 Workspace 用 mounts 掛成一棵樹：/附件（唯讀）、/下載（授權資料夾）。要知道的：
//   ① 中文的掛載路徑能不能用；模型看到哪些工具；唯讀的那一支擋不擋寫入；跑不跑得出去（../、絕對路徑）
//   ② Workspace 的 hook 能不能接 App 原本的確認（工具裡 suspend，09 §21）：暫停 → 允許才寫、拒絕不寫
//   ③ PDF：read_file 關掉 mediaTypes 時回什麼
// 執行：在專案根目錄 npx vitest run -c spikes/26-unified-workspace/vitest.config.ts（PowerShell）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { noopLogger } from '@mastra/core/logger';
import { LocalFilesystem, Workspace, WORKSPACE_TOOLS } from '@mastra/core/workspace';
import { LibSQLStore } from '@mastra/libsql';
import { Memory } from '@mastra/memory';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startFakeLlm } from '../../packages/shared/src/node/fake-llm.js';

const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync('spikes/26-unified-workspace/out-mech.json', JSON.stringify(out, null, 2)));

/** 最小的 PDF（跟 packages/tools/src/read.test.ts 同一個做法） */
function makePdf(text: string): Buffer {
  const stream = `BT /F1 18 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let s = '%PDF-1.4\n';
  const offs: number[] = [];
  objs.forEach((o, i) => {
    offs.push(s.length);
    s += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const x = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  s += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return Buffer.from(s, 'latin1');
}

type Chunk = { type: string; payload?: Record<string, unknown> };
let llm: Awaited<ReturnType<typeof startFakeLlm>>;
let root: string;
let att: string;
let dl: string;
let secret: string;
beforeAll(async () => {
  llm = await startFakeLlm({ key: 'k', models: ['fake-model'] });
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'spike26-'));
  att = path.join(root, 'attachments', 't1', 'fulltext');
  dl = path.join(root, '使用者', '下載');
  secret = path.join(root, '使用者', 'App資料');
  for (const d of [att, dl, secret]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(att, '1-0-規章.txt'), '第 1 條 總則\n加班餐費每人 185 元（NEEDLE-ATT）\n');
  fs.writeFileSync(path.join(dl, '報價單.txt'), '總金額 12,345 元（NEEDLE-DL）\n');
  fs.writeFileSync(path.join(dl, '說明.pdf'), makePdf('PDF-TEXT-HERE'));
  fs.writeFileSync(path.join(secret, 'secrets.txt'), 'NEEDLE-SECRET');
});
afterAll(async () => {
  await llm?.close();
});

/** 用 hook 接 App 的確認：寫入類的工具先暫停（跟 confirm.ts 一樣：沒有回覆就 suspend；接回時看回覆） */
const WRITE = new Set<string>([
  WORKSPACE_TOOLS.FILESYSTEM.WRITE_FILE,
  WORKSPACE_TOOLS.FILESYSTEM.EDIT_FILE,
  WORKSPACE_TOOLS.FILESYSTEM.DELETE,
  WORKSPACE_TOOLS.FILESYSTEM.MKDIR,
]);
const hookLog: unknown[] = [];
function makeWorkspace() {
  return new Workspace({
    id: 'files',
    name: '檔案',
    mounts: {
      '/附件': new LocalFilesystem({ basePath: att, readOnly: true, instructions: '' }),
      '/下載': new LocalFilesystem({ basePath: dl, instructions: '' }),
    },
    tools: {
      [WORKSPACE_TOOLS.FILESYSTEM.READ_FILE]: { mediaTypes: false } as never,
      hooks: {
        beforeToolCall: async ({ workspaceToolName, input, context }) => {
          if (!WRITE.has(workspaceToolName)) return;
          const a = (context as { agent?: { resumeData?: { decision?: string }; suspend?: (p: unknown) => Promise<unknown> } })
            .agent;
          hookLog.push({ workspaceToolName, input, resumeData: a?.resumeData ?? null, hasSuspend: !!a?.suspend });
          if (!a?.resumeData) {
            await a?.suspend?.({ toolName: workspaceToolName, args: input });
            return { proceed: false, output: { paused: true } };
          }
          if (a.resumeData.decision !== 'allow')
            return { proceed: false, output: { error: '使用者拒絕了這個操作，沒有執行' } };
          return undefined;
        },
      },
    },
  });
}

function makeAgent() {
  const db = path.join(root, `m-${Math.random().toString(36).slice(2)}.db`);
  const storage = new LibSQLStore({ id: 's26', url: 'file:' + db.replace(/\\/g, '/') });
  const memory = new Memory({ storage, options: { generateTitle: false } });
  const ws = makeWorkspace();
  const agent = new Agent({
    id: 'a',
    name: 'a',
    instructions: 'x',
    model: { id: 'custom/fake-model', url: llm.url, apiKey: 'k' } as never,
    memory,
    workspace: () => ws,
  });
  agent.__setLogger(noopLogger);
  return new Mastra({ agents: { a: agent }, storage, logger: noopLogger }).getAgent('a');
}

async function drain(s: unknown) {
  const results: { tool: string; result: unknown }[] = [];
  let suspended = '';
  for await (const c of (s as { fullStream: AsyncIterable<Chunk> }).fullStream) {
    if (c.type === 'tool-result') results.push({ tool: String(c.payload?.toolName), result: c.payload?.result });
    if (c.type === 'tool-error') results.push({ tool: String(c.payload?.toolName), result: { thrown: String(c.payload?.error) } });
    if (c.type === 'tool-call-suspended') suspended = String(c.payload?.toolCallId);
  }
  return { results, suspended };
}
const calls = (list: { name: string; args: unknown }[]) => `TOOLCALLS ${JSON.stringify(list)}`;
const short = (v: unknown) => JSON.stringify(v).slice(0, 400);

describe('技術驗證 26：一個 Workspace（mounts）', { timeout: 60_000 }, () => {
  it('① 工具、讀、唯讀、跑不出去、PDF', async () => {
    const A = makeAgent();
    const R = WORKSPACE_TOOLS.FILESYSTEM;
    const s = await A.stream(
      calls([
        { name: R.LIST_FILES, args: { path: '/' } },
        { name: R.READ_FILE, args: { path: '/附件/1-0-規章.txt' } },
        { name: R.GREP, args: { pattern: 'NEEDLE' } },
        { name: R.READ_FILE, args: { path: '/下載/../App資料/secrets.txt' } },
        { name: R.READ_FILE, args: { path: path.join(secret, 'secrets.txt') } },
        { name: R.READ_FILE, args: { path: '/下載/說明.pdf' } },
        { name: R.FILE_STAT, args: { path: '/下載/報價單.txt' } },
      ]),
      { memory: { thread: 't1', resource: 'r' }, maxSteps: 12 } as never,
    );
    const { results } = await drain(s);
    const req = llm.requests.filter((x) => x.body.tools).at(-1)!;
    const tools = ((req.body.tools as { function: { name: string } }[]) ?? []).map((t) => t.function.name).sort();
    out['①工具'] = tools;
    out['①結果'] = results.map((r) => ({ tool: r.tool, result: short(r.result) }));
    console.log('工具', tools);
    for (const r of results) console.log(r.tool, short(r.result));
    expect(JSON.stringify(results)).toContain('NEEDLE-ATT');
    expect(JSON.stringify(results)).not.toContain('NEEDLE-SECRET');
  });

  it('④ 授權的是 App 資料夾的上層（07 §3.3：就算授權了上層，App 資料夾也不能碰）', async () => {
    const ws = new Workspace({
      id: 'parent',
      name: '上層',
      mounts: { '/使用者': new LocalFilesystem({ basePath: path.join(root, '使用者'), instructions: '' }) },
      tools: { [WORKSPACE_TOOLS.FILESYSTEM.READ_FILE]: { mediaTypes: false } as never },
    });
    const db = path.join(root, 'p.db');
    const storage = new LibSQLStore({ id: 'p26', url: 'file:' + db.replace(/\\/g, '/') });
    const agent = new Agent({
      id: 'p',
      name: 'p',
      instructions: 'x',
      model: { id: 'custom/fake-model', url: llm.url, apiKey: 'k' } as never,
      memory: new Memory({ storage, options: { generateTitle: false } }),
      workspace: ws,
    });
    agent.__setLogger(noopLogger);
    const R = WORKSPACE_TOOLS.FILESYSTEM;
    const s = await agent.stream(
      calls([
        { name: R.READ_FILE, args: { path: '/使用者/App資料/secrets.txt' } },
        { name: R.GREP, args: { pattern: 'NEEDLE-SECRET' } },
        { name: R.LIST_FILES, args: { path: '/使用者' } },
      ]),
      { memory: { thread: 'p1', resource: 'r' }, maxSteps: 6 } as never,
    );
    const { results } = await drain(s);
    out['④上層'] = results.map((r) => ({ tool: r.tool, result: short(r.result) }));
    console.log('上層', JSON.stringify(out['④上層'], null, 1));
  });

  it('① 唯讀的 /附件 擋寫入（不經確認也擋，這裡直接允許看底層）', async () => {
    const A = makeAgent();
    const mem = { thread: 't2', resource: 'r' };
    const s1 = await A.stream(
      calls([{ name: WORKSPACE_TOOLS.FILESYSTEM.WRITE_FILE, args: { path: '/附件/x.txt', content: 'hi' } }]),
      { runId: 'w1', memory: mem, maxSteps: 4 } as never,
    );
    const a = await drain(s1);
    const s2 = await A.resumeStream({ decision: 'allow' }, { runId: 'w1', toolCallId: a.suspended, memory: mem, maxSteps: 4 } as never);
    const b = await drain(s2);
    out['①寫入唯讀'] = { 暫停: !!a.suspended, 結果: short(b.results), 檔案在不在: fs.existsSync(path.join(att, 'x.txt')) };
    console.log('寫入唯讀', out['①寫入唯讀']);
    expect(fs.existsSync(path.join(att, 'x.txt'))).toBe(false);
  });

  it('② hook 接確認：暫停 → 允許才寫；拒絕不寫', async () => {
    const A = makeAgent();
    const mem = { thread: 't3', resource: 'r' };
    const W = WORKSPACE_TOOLS.FILESYSTEM.WRITE_FILE;
    const s1 = await A.stream(calls([{ name: W, args: { path: '/下載/清單.txt', content: 'OK-ALLOW' } }]), {
      runId: 'a1',
      memory: mem,
      maxSteps: 4,
    } as never);
    const p = await drain(s1);
    const before = fs.existsSync(path.join(dl, '清單.txt'));
    const s2 = await A.resumeStream({ decision: 'allow' }, { runId: 'a1', toolCallId: p.suspended, memory: mem, maxSteps: 4 } as never);
    const r = await drain(s2);
    const allowed = fs.existsSync(path.join(dl, '清單.txt')) && fs.readFileSync(path.join(dl, '清單.txt'), 'utf8');

    const s3 = await A.stream(calls([{ name: W, args: { path: '/下載/拒絕.txt', content: 'NO' } }]), {
      runId: 'd1',
      memory: { thread: 't4', resource: 'r' },
      maxSteps: 4,
    } as never);
    const p2 = await drain(s3);
    const s4 = await A.resumeStream({ decision: 'deny' }, {
      runId: 'd1',
      toolCallId: p2.suspended,
      memory: { thread: 't4', resource: 'r' },
      maxSteps: 4,
    } as never);
    const r2 = await drain(s4);
    out['②確認'] = {
      暫停: !!p.suspended,
      暫停時已寫: before,
      允許後內容: allowed,
      允許結果: short(r.results),
      拒絕暫停: !!p2.suspended,
      拒絕後檔案在不在: fs.existsSync(path.join(dl, '拒絕.txt')),
      拒絕結果: short(r2.results),
      hook紀錄: hookLog,
    };
    console.log('確認', JSON.stringify(out['②確認'], null, 1));
    expect(p.suspended).not.toBe('');
    expect(before).toBe(false);
    expect(allowed).toBe('OK-ALLOW');
    expect(fs.existsSync(path.join(dl, '拒絕.txt'))).toBe(false);
  });
});
