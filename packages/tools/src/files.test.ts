// App 的檔案工具的測試（07 §3.1 第 8～11 項、09 §24）：真的 Workspace（mounts）掛暫時資料夾；確認和資源回收筒用假的
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalFilesystem, Workspace } from '@mastra/core/workspace';
import { beforeEach, describe, expect, it } from 'vitest';
import { createFileTools, fileToolAsk, type FileToolEnv, type TreeFilesystem } from './files.js';
import { DOCUMENT_CHARS_PER_CALL } from './read.js';
import { blankPdf, makePdf } from '@projecta/shared/testing';

let root: string;
let docs: string;
let work: string;
let att: string;
let tree: TreeFilesystem;
let trashed: string[];
let ac: AbortController;

const env = (over: Partial<FileToolEnv> = {}): FileToolEnv => ({
  fs: tree,
  signal: ac.signal,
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
  work = path.join(root, 'Work');
  att = path.join(root, 'fulltext');
  for (const d of [path.join(docs, '下載'), work, att]) fs.mkdirSync(d, { recursive: true });
  for (const n of ['發票1.pdf', '發票2.pdf', '發票3.pdf', '發票4.pdf', '筆記.txt'])
    fs.writeFileSync(path.join(docs, '下載', n), n === '筆記.txt' ? '報價單總金額 128400' : 'x');
  fs.writeFileSync(path.join(att, '規章.txt'), '第 1 條');
  // core 的 FolderTree 的兩個判斷照它的定義補上：可以寫的資料夾能存檔；路徑本來就是完整的
  const composite = new Workspace({
    id: 'files-test',
    mounts: {
      '/附件': new LocalFilesystem({ basePath: att, readOnly: true, instructions: '' }),
      '/Docs': new LocalFilesystem({ basePath: docs, instructions: '' }),
      '/Work': new LocalFilesystem({ basePath: work, instructions: '' }),
    },
  }).filesystem as unknown as Omit<TreeFilesystem, 'canSave' | 'treePath'>;
  tree = Object.assign(composite, {
    canSave: (p: string) => {
      const m = composite.getFilesystemForPath(p);
      return !!m && !m.readOnly;
    },
    treePath: (p: string) => p,
  });
  trashed = [];
  ac = new AbortController();
});

describe('搬移、複製（Workspace 原生的 moveFile / copyFile）', () => {
  it('搬移：搬進資料夾；執行前要問（需確認，由 Mastra 那一層問），卡上每一項寫移到哪裡（UI-33）', async () => {
    fs.mkdirSync(path.join(docs, '發票'));
    const items = [1, 2].map((i) => ({ from: `/Docs/下載/發票${i}.pdf`, to: '/Docs/發票' }));
    const ask = fileToolAsk(tree);
    const show = {
      kind: 'items',
      items: [1, 2].map((i) => ({ name: `發票${i}.pdf`, sub: '移到 Docs › 發票' })),
    };
    expect(await ask('moveFiles', { items })).toEqual({ level: 'confirm', reason: '搬移 2 個項目', show });
    expect(await ask('copyFiles', { items })).toEqual({ level: 'confirm', reason: '複製 2 個項目', show });
    // to 不是已經有的資料夾：同一個資料夾裡是改名；別的資料夾寫路徑，名稱變了加在最後
    expect(
      await ask('moveFiles', {
        items: [
          { from: '/Docs/下載/筆記.txt', to: '/Docs/下載/筆記-定稿.txt' },
          { from: '/Docs/下載/發票3.pdf', to: '/Work/三月.pdf' },
        ],
      }),
    ).toMatchObject({
      // 標題照實際做的：有改名也有搬移（全面檢查 37b）
      reason: '搬移 / 改名 2 個項目',
      show: {
        items: [
          { name: '筆記.txt', sub: '改名為 筆記-定稿.txt' },
          { name: '發票3.pdf', sub: '移到 Work › 三月.pdf' },
        ],
      },
    });
    // 一項都做不成的不問（一定失敗）：搬進、複製進存不了的地方；從唯讀的地方搬走（複製出來可以）
    const into = (to: string) => [{ from: '/Docs/下載/發票3.pdf', to }];
    expect(await ask('moveFiles', { items: into('/附件') })).toBeUndefined();
    expect(await ask('copyFiles', { items: into('/沒有/a.pdf') })).toBeUndefined();
    expect(await ask('moveFiles', { items: [{ from: '/附件/規章.txt', to: '/Work' }] })).toBeUndefined();
    expect(await ask('copyFiles', { items: [{ from: '/附件/規章.txt', to: '/Work' }] })).toMatchObject({
      level: 'confirm',
    });
    // /附件 裡 App 複本的名字（時間-序號-檔名）寫回使用者附的檔名（全面檢查 08E-6）
    expect(await ask('copyFiles', { items: [{ from: '/附件/1734567890123-0-報價.pdf', to: '/Work' }] })).toMatchObject({
      show: { items: [{ name: '報價.pdf', sub: '移到 Work' }] },
    });
    const r = await call(createFileTools(env()), 'moveFiles', { items });
    expect(r.done).toEqual([
      { from: '/Docs/下載/發票1.pdf', to: '/Docs/發票/發票1.pdf' },
      { from: '/Docs/下載/發票2.pdf', to: '/Docs/發票/發票2.pdf' },
    ]);
    expect(fs.existsSync(path.join(docs, '發票', '發票1.pdf'))).toBe(true);
    expect(fs.existsSync(path.join(docs, '下載', '發票1.pdf'))).toBe(false);
  });

  it('跨授權資料夾搬檔案、改名；複製整個資料夾（同一個授權資料夾裡）', async () => {
    const t = createFileTools(env());
    const r = await call(t, 'moveFiles', { items: [{ from: '/Docs/下載/筆記.txt', to: '/Work/報價筆記.txt' }] });
    expect(r.errors).toEqual([]);
    expect(fs.readFileSync(path.join(work, '報價筆記.txt'), 'utf8')).toBe('報價單總金額 128400');
    const c = await call(t, 'copyFiles', { items: [{ from: '/Docs/下載', to: '/Docs/備份' }] });
    expect(c.errors).toEqual([]);
    expect(fs.readdirSync(path.join(docs, '備份'))).toHaveLength(4);
  });

  it('整個資料夾跨授權資料夾（2026-12-15）：複製、搬移含子資料夾的內容；搬移後原本的拿掉', async () => {
    fs.mkdirSync(path.join(docs, '下載', '子', '孫'), { recursive: true });
    fs.writeFileSync(path.join(docs, '下載', '子', '孫', '深.txt'), '深');
    const t = createFileTools(env());
    const c = await call(t, 'copyFiles', { items: [{ from: '/Docs/下載', to: '/Work' }] });
    expect(c.errors).toEqual([]);
    expect(c.done).toEqual([{ from: '/Docs/下載', to: '/Work/下載' }]);
    expect(fs.readdirSync(path.join(work, '下載')).sort()).toEqual(fs.readdirSync(path.join(docs, '下載')).sort());
    expect(fs.readFileSync(path.join(work, '下載', '子', '孫', '深.txt'), 'utf8')).toBe('深');
    const m = await call(t, 'moveFiles', { items: [{ from: '/Docs/下載', to: '/Work/搬來的' }] });
    expect(m.errors).toEqual([]);
    expect(fs.existsSync(path.join(docs, '下載'))).toBe(false);
    expect(fs.readFileSync(path.join(work, '搬來的', '筆記.txt'), 'utf8')).toBe('報價單總金額 128400');
    expect(fs.readFileSync(path.join(work, '搬來的', '子', '孫', '深.txt'), 'utf8')).toBe('深');
  });

  it('整個資料夾跨授權資料夾搬到一半按停止：原本的資料夾還在，回報複製了幾個', async () => {
    let n = 0;
    // 複製了 2 個檔案後按停止
    const spy = new Proxy(tree, {
      get(t, k, recv) {
        if (k === 'copyFile')
          return async (...a: Parameters<TreeFilesystem['copyFile']>) => {
            await t.copyFile(...a);
            if (++n === 2) ac.abort();
          };
        const v = Reflect.get(t, k, recv);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    const r = await call(createFileTools(env({ fs: spy })), 'moveFiles', {
      items: [{ from: '/Docs/下載', to: '/Work' }],
    });
    expect(r.stopped).toBe(true);
    expect(String(r.note)).toBe(
      '使用者停止：「/Docs/下載」搬到一半，已複製 2 個檔案到「/Work/下載」，原本的資料夾還在',
    );
    expect(fs.readdirSync(path.join(docs, '下載'))).toHaveLength(5);
    expect(fs.readdirSync(path.join(work, '下載'))).toHaveLength(2);
  });

  it('整個資料夾複製到一半失敗：複製到一半的刪掉，原本的還在（全面檢查 08E-44）', async () => {
    let n = 0;
    // 第 3 個檔案複製失敗
    const spy = new Proxy(tree, {
      get(t, k, recv) {
        if (k === 'copyFile')
          return async (...a: Parameters<TreeFilesystem['copyFile']>) => {
            if (++n === 3) throw new Error('磁碟滿了');
            await t.copyFile(...a);
          };
        const v = Reflect.get(t, k, recv);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    // 全部失敗：工具丟錯誤，原因寫在裡面
    await expect(
      call(createFileTools(env({ fs: spy })), 'copyFiles', { items: [{ from: '/Docs/下載', to: '/Work' }] }),
    ).rejects.toThrow('/Docs/下載：磁碟滿了（複製到一半的「/Work/下載」已經刪掉）');
    expect(fs.existsSync(path.join(work, '下載'))).toBe(false);
    expect(fs.readdirSync(path.join(docs, '下載'))).toHaveLength(5);
  });

  it('搬到一半按停止：做完目前這個就停，回報做到哪裡', async () => {
    fs.mkdirSync(path.join(docs, '發票'));
    let n = 0;
    // 第 2 個搬完後才按停止
    const spy = new Proxy(tree, {
      get(t, k, recv) {
        if (k === 'moveFile')
          return async (...a: Parameters<TreeFilesystem['moveFile']>) => {
            await t.moveFile(...a);
            if (++n === 2) ac.abort();
          };
        const v = Reflect.get(t, k, recv);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
    const items = [1, 2, 3, 4].map((i) => ({ from: `/Docs/下載/發票${i}.pdf`, to: '/Docs/發票' }));
    const r = await call(createFileTools(env({ fs: spy })), 'moveFiles', { items });
    expect(r.done).toHaveLength(2);
    expect(String(r.note)).toBe('使用者停止：已搬 2 個，剩 2 個沒搬');
    expect(fs.readdirSync(path.join(docs, '發票'))).toHaveLength(2);
  });

  it('不覆蓋已經存在的檔案；唯讀的 /附件 不能搬出來改', async () => {
    fs.writeFileSync(path.join(work, '發票1.pdf'), 'old');
    const t = createFileTools(env());
    await expect(call(t, 'moveFiles', { items: [{ from: '/Docs/下載/發票1.pdf', to: '/Work' }] })).rejects.toThrow(
      '已經存在',
    );
    expect(fs.readFileSync(path.join(work, '發票1.pdf'), 'utf8')).toBe('old');
    await expect(call(t, 'moveFiles', { items: [{ from: '/附件/規章.txt', to: '/Work' }] })).rejects.toThrow();
    expect(fs.existsSync(path.join(att, '規章.txt'))).toBe(true);
  });

  it('同一個授權資料夾裡搬資料夾：改名、搬進另一個資料夾，裡面的東西都在；已經存在的不覆蓋', async () => {
    fs.mkdirSync(path.join(docs, '下載', '子', '孫'), { recursive: true });
    fs.writeFileSync(path.join(docs, '下載', '子', '孫', '深.txt'), '深');
    const t = createFileTools(env());
    const r = await call(t, 'moveFiles', { items: [{ from: '/Docs/下載', to: '/Docs/舊下載' }] });
    expect(r.errors).toEqual([]);
    expect(r.done).toEqual([{ from: '/Docs/下載', to: '/Docs/舊下載' }]);
    expect(fs.existsSync(path.join(docs, '下載'))).toBe(false);
    expect(fs.readFileSync(path.join(docs, '舊下載', '子', '孫', '深.txt'), 'utf8')).toBe('深');
    fs.mkdirSync(path.join(docs, '封存'));
    const into = await call(t, 'moveFiles', { items: [{ from: '/Docs/舊下載', to: '/Docs/封存' }] });
    expect(into.done).toEqual([{ from: '/Docs/舊下載', to: '/Docs/封存/舊下載' }]);
    expect(fs.readFileSync(path.join(docs, '封存', '舊下載', '筆記.txt'), 'utf8')).toBe('報價單總金額 128400');
    fs.mkdirSync(path.join(docs, '甲'));
    fs.mkdirSync(path.join(docs, '乙'));
    fs.writeFileSync(path.join(docs, '乙', '留著.txt'), 'x');
    await expect(call(t, 'moveFiles', { items: [{ from: '/Docs/甲', to: '/Docs/乙' }] })).resolves.toMatchObject({
      done: [{ to: '/Docs/乙/甲' }],
    });
    fs.mkdirSync(path.join(docs, '甲'));
    await expect(call(t, 'moveFiles', { items: [{ from: '/Docs/甲', to: '/Docs/乙' }] })).rejects.toThrow('已經存在');
    expect(fs.existsSync(path.join(docs, '乙', '留著.txt'))).toBe(true);
  });

  it('資料夾不能搬、複製到它自己裡面（結尾多一個斜線也一樣），原本的不動', async () => {
    fs.mkdirSync(path.join(docs, '下載', '子', '孫'), { recursive: true });
    fs.writeFileSync(path.join(docs, '下載', '子', '孫', '深.txt'), '深');
    const t = createFileTools(env());
    for (const tool of ['moveFiles', 'copyFiles'] as const)
      for (const to of ['/Docs/下載/子', '/Docs/下載/子/新的', '/Docs/下載/新的/']) {
        await expect(call(t, tool, { items: [{ from: '/Docs/下載', to }] })).rejects.toThrow('到它自己裡面');
      }
    expect(fs.readdirSync(path.join(docs, '下載'))).toHaveLength(6);
    expect(fs.readdirSync(path.join(docs, '下載', '子'))).toEqual(['孫']);
  });

  it('授權資料夾本身不能搬走、不能刪（只能動它裡面的）；可以複製', async () => {
    const t = createFileTools(env());
    for (const from of ['/Docs', '/Docs/', '/Docs/下載/..'])
      await expect(call(t, 'moveFiles', { items: [{ from, to: '/Work/搬走' }] })).rejects.toThrow(
        '是資料夾本身，不能搬移',
      );
    await expect(call(t, 'deleteFiles', { paths: ['/Docs', '/Work/'] })).rejects.toThrow('是資料夾本身，不能刪除');
    expect(trashed).toEqual([]);
    expect(fs.existsSync(path.join(docs, '下載', '筆記.txt'))).toBe(true);
    const c = await call(t, 'copyFiles', { items: [{ from: '/Docs', to: '/Work/備份' }] });
    expect(c.errors).toEqual([]);
    expect(fs.readFileSync(path.join(work, '備份', '下載', '筆記.txt'), 'utf8')).toBe('報價單總金額 128400');
  });

  it('全部失敗就丟錯（畫面那一步是紅色）：例如 MCP 回的相對路徑（2026-12-04 使用者實測）', async () => {
    const items = [{ from: 'temp_screenshot.png', to: '/Docs/下載' }];
    await expect(call(createFileTools(env()), 'moveFiles', { items })).rejects.toThrow(
      'temp_screenshot.png：找不到：temp_screenshot.png',
    );
  });

  it('部分成功：回做好的和失敗的', async () => {
    const items = [
      { from: '/Docs/下載/筆記.txt', to: '/Work' },
      { from: '/Docs/沒有.txt', to: '/Work' },
    ];
    const r = await call(createFileTools(env()), 'copyFiles', { items });
    expect(r.done).toHaveLength(1);
    expect(r.errors).toHaveLength(1);
  });
});

describe('刪除（進資源回收筒）', () => {
  it('危險等級、交給 Main 移到資源回收筒（真實路徑）；沒掛上去的、唯讀的、找不到的不刪', async () => {
    const paths = ['/Docs/下載/發票1.pdf', '/Outside/x.txt', '/附件/規章.txt', '/Docs/沒有.txt'];
    const r = await call(createFileTools(env()), 'deleteFiles', { paths });
    expect(await fileToolAsk(tree)('deleteFiles', { paths })).toEqual({
      level: 'danger',
      reason: '刪除 4 個項目（移到資源回收筒）',
      warn: '刪除每次都會問，不能一律允許。',
      show: {
        kind: 'items',
        items: [
          { name: '發票1.pdf', sub: 'Docs › 下載' },
          { name: 'x.txt', sub: 'Outside' },
          { name: '規章.txt', sub: '附件' },
          { name: '沒有.txt', sub: 'Docs' },
        ],
      },
    });
    expect(trashed).toEqual([path.join(docs, '下載', '發票1.pdf')]);
    expect(r.done).toEqual(['/Docs/下載/發票1.pdf']);
    expect(r.errors).toHaveLength(3);
    // 存不了的地方（/附件、/MCP輸出）一開始就不刪（全面檢查 08D-30）
    expect(r.errors).toContain('只能刪助理的資料夾、授權資料夾裡的，不能刪除：/附件/規章.txt');
    expect(fs.existsSync(path.join(att, '規章.txt'))).toBe(true);
    // 全部都在存不了的地方：不問（一定失敗）
    expect(await fileToolAsk(tree)('deleteFiles', { paths: ['/附件/規章.txt', '/Outside/x.txt'] })).toBeUndefined();
  });
});

describe('讀文件', () => {
  it('不用問；用樹裡的路徑讀；文字檔說不讀（不指名工具：外面、計算裡讀文字檔的工具不同）', async () => {
    fs.writeFileSync(path.join(docs, '下載', '報價.pdf'), makePdf(['TOTAL 128400']));
    const r = await call(createFileTools(env()), 'readDocument', { path: '/Docs/下載/報價.pdf' });
    expect(r).toMatchObject({ pages: 1, content: '--- 第 1 頁 ---\nTOTAL 128400' });
    expect(r.next).toBeUndefined();
    expect(await fileToolAsk(tree)('readDocument', { path: '/Docs/下載/報價.pdf' })).toBeUndefined();
    await expect(call(createFileTools(env()), 'readDocument', { path: '/Docs/下載/筆記.txt' })).rejects.toThrow(
      '這是文字檔，讀文件只讀 PDF 和 Office 檔',
    );
    // 其他種類：只說讀文件讀得到的（全面檢查 01-33）
    fs.writeFileSync(path.join(docs, '下載', '圖.png'), 'x');
    await expect(call(createFileTools(env()), 'readDocument', { path: '/Docs/下載/圖.png' })).rejects.toThrow(
      /讀文件只讀 PDF 和 Office 檔（/,
    );
  });

  it('很長的 PDF 不截斷：整頁為單位分段，告訴模型下一次從第幾頁讀，讀得到最後一頁（2026-12-08）', async () => {
    const line = 'X'.repeat(20);
    const pages = Array.from({ length: 1000 }, (_, i) => `P${i + 1}${line}`);
    fs.writeFileSync(path.join(docs, '下載', '長.pdf'), makePdf(pages));
    const tools = createFileTools(env());
    let page = 1;
    const seen: string[] = [];
    for (let i = 0; i < 20 && page; i++) {
      const r = (await call(tools, 'readDocument', { path: '/Docs/下載/長.pdf', page })) as {
        content: string;
        next?: string;
      };
      expect(r.content.length).toBeLessThanOrEqual(DOCUMENT_CHARS_PER_CALL);
      seen.push(r.content);
      const m = /page: (\d+)/.exec(r.next ?? '');
      page = m ? Number(m[1]) : 0;
    }
    expect(page).toBe(0);
    const all = seen.join('\n\n');
    expect(all).toContain('--- 第 1 頁 ---\nP1' + line);
    expect(all).toContain('--- 第 1000 頁 ---\nP1000' + line);
    expect(seen.length).toBeGreaterThan(1);
  });

  it('一頁就超過一次的量：切在上限，用 page＋offset 讀同一頁後面的；「從哪裡接著讀」放在內容前面（2026-12-08）', async () => {
    const big = Array.from({ length: 7_000 }, (_, i) => `W${String(i).padStart(5, '0')}`).join(' ');
    fs.writeFileSync(path.join(docs, '下載', '大頁.pdf'), makePdf([big, 'END-PAGE-2']));
    const tools = createFileTools(env());
    let at: { page: number; offset?: number } | null = { page: 1 };
    const seen: string[] = [];
    for (let i = 0; i < 10 && at; i++) {
      const r = (await call(tools, 'readDocument', { path: '/Docs/下載/大頁.pdf', ...at })) as {
        content: string;
        next?: string;
      };
      expect(r.content.length).toBeLessThanOrEqual(DOCUMENT_CHARS_PER_CALL);
      if (r.next) expect(Object.keys(r).indexOf('next')).toBeLessThan(Object.keys(r).indexOf('content'));
      seen.push(r.content);
      const m = /page: (\d+)(?:, offset: (\d+))?/.exec(r.next ?? '');
      at = m ? { page: Number(m[1]), ...(m[2] ? { offset: Number(m[2]) } : {}) } : null;
    }
    expect(at).toBeNull();
    // 第 1 頁約 4.9 萬字：第一次讀到上限，第二次從同一頁後面接著、連第 2 頁一起讀完
    expect(seen.length).toBe(2);
    const text = seen.map((s) => s.replace(/--- 第 \d+ 頁 ---\n/g, '')).join('');
    expect(text).toContain('W00000');
    expect(text).toContain('W06999');
    expect(text).toContain('END-PAGE-2');
  });

  it('掃描檔（沒有文字）：一次 5 頁畫成圖片，照 read_file 讀圖片的原生格式交給模型；page 讀後面的', async () => {
    fs.writeFileSync(path.join(docs, '下載', '掃描.pdf'), blankPdf(7));
    const tools = createFileTools(env());
    const r = await call(tools, 'readDocument', { path: '/Docs/下載/掃描.pdf' });
    expect(r.content).toBe('掃描檔，沒有文字，第 1～5 頁轉成圖片（共 7 頁），後面的用 page: 6 再讀');
    expect(r.images).toHaveLength(5);
    const toModel = (tools.readDocument as unknown as { toModelOutput: (o: unknown) => unknown }).toModelOutput;
    const m = toModel(r) as { type: string; value: { type: string; mediaType?: string }[] };
    expect(m.type).toBe('content');
    expect(m.value[0]).toMatchObject({ type: 'text' });
    expect(m.value.slice(1).map((v) => `${v.type} ${v.mediaType}`)).toEqual(Array(5).fill('media image/png'));
    // 一般的結果不動（Mastra 照原本的方式送）
    expect(toModel({ path: 'x', content: 'y' })).toBeUndefined();
    const r2 = await call(tools, 'readDocument', { path: '/Docs/下載/掃描.pdf', page: 6 });
    expect(r2.content).toBe('掃描檔，沒有文字，第 6～7 頁轉成圖片（共 7 頁）');
    expect(r2.images).toHaveLength(2);
    await expect(call(tools, 'readDocument', { path: '/Docs/下載/掃描.pdf', page: 9 })).rejects.toThrow(
      '這份 PDF 只有 7 頁',
    );
  });

  it('附件的原始檔在 /附件 裡（跟授權資料夾一樣，2026-12-10）：用樹裡的路徑讀', async () => {
    fs.writeFileSync(path.join(att, '報價.pdf'), makePdf(['TOTAL 128400']));
    expect(await call(createFileTools(env()), 'readDocument', { path: '/附件/報價.pdf' })).toMatchObject({
      path: '/附件/報價.pdf',
      content: '--- 第 1 頁 ---\nTOTAL 128400',
    });
  });

  it('找不到就丟錯：只說樹裡的路徑，不帶電腦上的真實路徑（2026-12-10 原本丟 ENOENT＋真實路徑）', async () => {
    const tools = createFileTools(env());
    for (const p of ['/附件/沒有.xlsx', '/Docs/下載/沒有.pdf', '/不存在/a.pdf']) {
      const e = (await call(tools, 'readDocument', { path: p }).catch((x: unknown) => x)) as Error;
      expect(e).toBeInstanceOf(Error);
      expect(e.message).toBe(`找不到：${p}`);
    }
  });
});

it('工具說明：需確認的工具寫「直接呼叫即可」', () => {
  const t = createFileTools(env()) as unknown as Record<string, { description: string }>;
  for (const name of ['moveFiles', 'copyFiles', 'deleteFiles']) expect(t[name]!.description).toContain('直接呼叫即可');
});
