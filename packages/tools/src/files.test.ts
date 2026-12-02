// 本機檔案工具的測試：暫時資料夾；確認和資源回收筒用假的
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import type { Decision } from './confirm.js';
import { createFileTools, type FileToolEnv } from './files.js';

let root: string;
let docs: string;
let outside: string;
let asked: { toolName: string; level: string; reason: string }[];
/** 假的使用者回覆；null＝這次回答暫停了（等確認） */
let decision: Decision | null;
let trashed: string[];
let ac: AbortController;

const env = (over: Partial<FileToolEnv> = {}): FileToolEnv => ({
  folders: [docs],
  appDataDir: path.join(root, 'appdata'),
  signal: ac.signal,
  confirm: async (_ctx, a) => {
    if (a.level === 'safe') return { decision: 'allow' };
    asked.push({ toolName: a.toolName, level: a.level, reason: a.reason });
    return decision ? { decision } : null;
  },
  trash: async (p) => {
    for (const x of p) {
      trashed.push(x);
      fs.rmSync(x, { recursive: true });
    }
  },
  track: (_id, p) => p,
  ...over,
});
type AnyTool = { execute: (input: unknown, ctx: unknown) => Promise<unknown> };
const call = async (
  tools: ReturnType<typeof createFileTools>,
  name: keyof ReturnType<typeof createFileTools>,
  input: unknown,
) =>
  (await (tools[name] as unknown as AnyTool).execute(input, { agent: { toolCallId: 'c1' } })) as Record<
    string,
    unknown
  >;

beforeEach(() => {
  root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'tools-')));
  docs = path.join(root, 'Docs');
  outside = path.join(root, 'Outside');
  fs.mkdirSync(path.join(docs, '下載'), { recursive: true });
  fs.mkdirSync(outside);
  for (const n of ['發票1.pdf', '發票2.pdf', '發票3.pdf', '發票4.pdf', '筆記.txt'])
    fs.writeFileSync(path.join(docs, '下載', n), n === '筆記.txt' ? '報價單總金額 128400' : 'x');
  asked = [];
  decision = 'allow';
  trashed = [];
  ac = new AbortController();
});

describe('安全的工具：不問', () => {
  it('列出、搜尋（檔名、副檔名、內容）、讀取、資訊', async () => {
    const t = createFileTools(env());
    const list = await call(t, 'listFolder', { path: path.join(docs, '下載') });
    expect((list.items as unknown[]).length).toBe(5);
    expect((await call(t, 'searchFiles', { folder: docs, extensions: ['pdf'] })).results).toHaveLength(4);
    expect((await call(t, 'searchFiles', { folder: docs, contentContains: '128400' })).results).toHaveLength(1);
    expect((await call(t, 'readFile', { path: path.join(docs, '下載', '筆記.txt') })).content).toBe(
      '報價單總金額 128400',
    );
    expect((await call(t, 'fileInfo', { path: docs })).type).toBe('folder');
    expect(asked).toHaveLength(0);
  });

  it('沒授權的資料夾：不執行，回報原因', async () => {
    const t = createFileTools(env());
    const r = await call(t, 'listFolder', { path: outside });
    expect(String(r.error)).toContain('沒有授權');
  });

  it('讀取超過 30,000 字會截斷並註明', async () => {
    fs.writeFileSync(path.join(docs, 'long.txt'), '字'.repeat(40_000));
    const r = await call(createFileTools(env()), 'readFile', { path: path.join(docs, 'long.txt') });
    expect(String(r.content).length).toBe(30_000);
    expect(String(r.note)).toContain('40000');
  });
});

describe('需確認、危險', () => {
  it('搬移：先問（需確認），允許後搬進資料夾', async () => {
    const t = createFileTools(env());
    fs.mkdirSync(path.join(docs, '發票'));
    const items = [1, 2].map((i) => ({ from: path.join(docs, '下載', `發票${i}.pdf`), to: path.join(docs, '發票') }));
    const r = await call(t, 'moveFiles', { items });
    expect(asked).toEqual([{ toolName: 'moveFiles', level: 'confirm', reason: '搬移 2 個項目' }]);
    expect(r.done).toHaveLength(2);
    expect(fs.existsSync(path.join(docs, '發票', '發票1.pdf'))).toBe(true);
  });

  it('拒絕：不執行，告訴 LLM 使用者拒絕', async () => {
    decision = 'deny';
    const r = await call(createFileTools(env()), 'createFolder', { path: path.join(docs, '新資料夾') });
    expect(String(r.error)).toContain('拒絕');
    expect(fs.existsSync(path.join(docs, '新資料夾'))).toBe(false);
  });

  it('搬到一半按停止：做完目前這個就停，回報做到哪裡', async () => {
    fs.mkdirSync(path.join(docs, '發票'));
    let n = 0;
    const t = createFileTools(
      env({
        track: async (_id, p) => p,
        confirm: async () => ({ decision: 'allow' }),
      }),
    );
    // 第 2 個搬完後才按停止（用 fs.rename 的時機模擬：包一層 Promise）
    const items = [1, 2, 3, 4].map((i) => ({
      from: path.join(docs, '下載', `發票${i}.pdf`),
      to: path.join(docs, '發票'),
    }));
    const origRename = fs.promises.rename;
    fs.promises.rename = (async (a: fs.PathLike, b: fs.PathLike) => {
      await origRename(a, b);
      if (++n === 2) ac.abort();
    }) as typeof fs.promises.rename;
    try {
      const r = await call(t, 'moveFiles', { items });
      expect(r.done).toHaveLength(2);
      expect(String(r.note)).toBe('使用者停止：已搬 2 個，剩 2 個沒搬');
      expect(fs.readdirSync(path.join(docs, '發票'))).toHaveLength(2);
      expect(fs.readdirSync(path.join(docs, '下載')).filter((x) => x.endsWith('.pdf'))).toHaveLength(2);
    } finally {
      fs.promises.rename = origRename;
    }
  });

  it('不覆蓋已經存在的檔案', async () => {
    fs.writeFileSync(path.join(docs, '發票1.pdf'), 'old');
    const r = await call(createFileTools(env()), 'moveFiles', {
      items: [{ from: path.join(docs, '下載', '發票1.pdf'), to: path.join(docs, '發票1.pdf') }],
    });
    expect(r.errors).toHaveLength(1);
    expect(fs.readFileSync(path.join(docs, '發票1.pdf'), 'utf8')).toBe('old');
  });

  it('寫入 CSV：加 BOM、回傳存好的路徑；已經存在不覆寫', async () => {
    const t = createFileTools(env());
    const p = path.join(docs, '匯出', '前3名.csv');
    const r = await call(t, 'writeTextFile', { path: p, content: '客戶,金額\nA,1' });
    expect(r.savedFile).toBe(p);
    expect(fs.readFileSync(p, 'utf8').charCodeAt(0)).toBe(0xfeff);
    expect(String((await call(t, 'writeTextFile', { path: p, content: 'x' })).error)).toContain('已經存在');
  });

  it('刪除：危險等級、交給 Main 移到資源回收筒；白名單外的不刪', async () => {
    const t = createFileTools(env());
    const f = path.join(docs, '下載', '發票1.pdf');
    fs.writeFileSync(path.join(outside, 'x.txt'), 'x');
    const r = await call(t, 'deleteFiles', { paths: [f, path.join(outside, 'x.txt')] });
    expect(asked[0]?.level).toBe('danger');
    expect(trashed).toEqual([f]);
    expect(r.errors).toHaveLength(1);
    expect(fs.existsSync(path.join(outside, 'x.txt'))).toBe(true);
  });
});

describe('查看授權資料夾（getAuthorizedFolders，2026-11-26）', () => {
  it('回傳授權資料夾（正斜線）；沒有時說去哪裡加；不用問使用者', async () => {
    const one = await call(createFileTools(env()), 'getAuthorizedFolders', {});
    expect(one).toEqual({ authorizedFolders: [docs.split(path.sep).join('/')] });
    const none = await call(createFileTools(env({ folders: [] })), 'getAuthorizedFolders', {});
    expect(none).toEqual({ authorizedFolders: [], howToAddFolders: '使用者可以到設定頁「授權資料夾」加入資料夾' });
    expect(asked).toEqual([]);
  });

  it('路徑不存在：回報「找不到」和路徑，不是 ENOENT', async () => {
    const r = await call(createFileTools(env()), 'listFolder', { path: path.join(docs, 'Downloads') });
    expect(r.error).toBe(`找不到這個檔案或資料夾：${path.join(docs, 'Downloads').split(path.sep).join('/')}`);
  });

  it('工具說明：需確認的工具不再寫「需要使用者確認」，改成「直接呼叫即可」', () => {
    const t = createFileTools(env()) as unknown as Record<string, { description: string }>;
    for (const name of ['createFolder', 'moveFiles', 'copyFiles', 'writeTextFile', 'deleteFiles']) {
      expect(t[name]!.description).not.toContain('需要使用者確認');
      expect(t[name]!.description).toContain('直接呼叫即可');
    }
  });
});
