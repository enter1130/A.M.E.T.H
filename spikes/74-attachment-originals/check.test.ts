// 技術驗證 74 步驟 1（不呼叫模型）：Word、PDF 產生得出來嗎；App 的讀法（readFullText、readDocument）讀得到第 87 條、第 9 章嗎
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'vitest';
import { LocalFilesystem, Workspace } from '@mastra/core/workspace';
import { createFileTools, readFullText, type TreeFilesystem } from '@projecta/tools';
import { makeContract, SPECIAL } from './fixtures.js';

const DIR = 'spikes/74-attachment-originals';

it('測試資料和讀法', async () => {
  const files = await makeContract(path.join(DIR, 'data'));
  const rows: Record<string, unknown>[] = [];
  for (const [kind, f] of Object.entries(files)) {
    const r = await readFullText(f);
    const text = r.ok ? r.text : '';
    const ws = new Workspace({
      id: 'spike74',
      mounts: { '/附件': new LocalFilesystem({ basePath: fs.realpathSync.native(path.dirname(path.resolve(f))), readOnly: true, instructions: '' }) },
    });
    const tools = createFileTools({
      fs: ws.filesystem as unknown as TreeFilesystem,
      signal: new AbortController().signal,
      trash: async () => {},
      track: (_id, p) => p,
    }) as unknown as Record<string, { execute: (i: unknown, c: unknown) => Promise<unknown> }>;
    const ctx = { abortSignal: new AbortController().signal, workspace: ws };
    const first = JSON.stringify(await tools.readDocument!.execute({ path: `/附件/${path.basename(f)}` }, ctx));
    rows.push({
      檔: kind,
      大小KB: Math.round(fs.statSync(f).size / 1024),
      讀得到: r.ok,
      原因: r.ok ? undefined : r.reason,
      字數: text.length,
      頁數: r.ok ? r.pages : undefined,
      有第87條: text.includes(SPECIAL[87]!.slice(0, 20)),
      有第9章: /第九章/.test(text),
      第87條在第幾字: text.indexOf('第 87 條'),
      中文沒亂碼: text.includes('資訊系統委外服務契約'),
      讀文件第一次: first.slice(0, 200),
      讀文件第一次字數: first.length,
      讀文件的next: first.match(/"next":"[^"]*"/)?.[0],
    });
  }
  fs.writeFileSync(path.join(DIR, 'out-check.json'), JSON.stringify(rows, null, 2) + '\n');
  console.log(JSON.stringify(rows, null, 2));
  void os;
}, 300_000);
