// 技術驗證 25 第 3 部分：模型同時有 App 的檔案工具時（2026-12-04 使用者實測發現）
// 使用者實測：模型看不出「全文在 檔名」是附件工作區裡的檔案，用 App 的 searchFiles 在授權資料夾找到原檔、readFile 只讀到前 3 萬字；
// 之後用 mastra_workspace_grep 時填原檔的完整路徑（工作區外）→ read error，來回試到步數用完
// 這裡重現：App 的檔案工具（同樣的說明，結果模擬：授權資料夾有原檔）＋附件 Workspace
// X：現在的做法（Mastra 預設的工具名稱、現在的標記）
// Y：Mastra 原生的改名（tools 的 name）＋標記寫明用哪個工具、不在使用者的資料夾
// 每種兩輪（有記憶）：①「這份內容在說什麼？」②「員工旅遊…？第 598 節誰負責？年終獎金發幾個月？」
// 執行：在專案根目錄 node spikes/25-workspace-attachments/compete.mjs [X|Y]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire(process.cwd() + '/packages/core/package.json');
const load = (m) => import(pathToFileURL(req.resolve(m)).href);
const { Agent } = await load('@mastra/core/agent');
const { createTool } = await load('@mastra/core/tools');
const { LocalFilesystem, Workspace, WORKSPACE_TOOLS } = await load('@mastra/core/workspace');
const { noopLogger } = await load('@mastra/core/logger');
const { Memory } = await load('@mastra/memory');
const { LibSQLStore } = await load('@mastra/libsql');
const { z } = await load('zod');

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const model = { id: `custom/${env.MODEL_ID.replace(/^custom\//, '')}`, url: env.MODEL_URL, apiKey: env.API_KEY };

// 使用者實測用的那份（14 萬字）
const ORIG = 'C:/Users/me/Downloads/測試/大附件測試-會議紀錄彙編.txt';
const doc = fs.readFileSync(ORIG, 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws25c-'));
const FILE = '1796353466453-0-大附件測試-會議紀錄彙編.txt';
const full = path.join(tmp, 'fulltext');
fs.mkdirSync(full);
fs.writeFileSync(path.join(full, FILE), doc);

// App 的檔案工具：說明照 packages/tools/src/files.ts；結果模擬使用者的電腦（授權資料夾裡有原檔）
const calls = [];
const fake = (id, description, inputSchema, result) =>
  createTool({ id, description, inputSchema, execute: async (input) => (calls.push(`${id}(${JSON.stringify(input)})`), result(input)) });
const appTools = {
  getAuthorizedFolders: fake(
    'getAuthorizedFolders',
    '查看使用者授權的資料夾。檔案工具只能用在這些資料夾和裡面的子資料夾；回答跟授權資料夾有關的問題前，先呼叫這個工具。',
    z.object({}),
    () => ({ authorizedFolders: ['C:/Users/me/Downloads/測試', 'C:/Users/me/Downloads'] }),
  ),
  searchFiles: fake(
    'searchFiles',
    '在授權的資料夾（含子資料夾）裡搜尋檔案：依檔名包含的文字、副檔名、修改日期；文字檔可以搜尋內容。最多回傳 100 筆。不知道授權了哪些資料夾時，先呼叫 getAuthorizedFolders。',
    z.object({ folder: z.string(), nameContains: z.string().optional(), contentContains: z.string().optional() }),
    (i) =>
      (i.nameContains && !'大附件測試-會議紀錄彙編.txt'.includes(i.nameContains)) ||
      (i.contentContains && !doc.includes(i.contentContains))
        ? { results: [] }
        : { results: [{ path: ORIG.replace(/\//g, '\\'), size: 391397 }] },
  ),
  readFile: fake(
    'readFile',
    '讀取檔案內容。支援文字類（txt、md、csv、json、log）和 PDF 的文字；超過 30,000 字會截斷。',
    z.object({ path: z.string() }),
    (i) =>
      path.resolve(i.path) === path.resolve(ORIG)
        ? { path: ORIG, content: doc.slice(0, 30000), truncated: { originalLength: doc.length } }
        : { error: '找不到檔案' },
  ),
};

const mode = process.argv[2] ?? 'Y';
const NAMES = {
  [WORKSPACE_TOOLS.FILESYSTEM.READ_FILE]: 'readAttachment',
  [WORKSPACE_TOOLS.FILESYSTEM.GREP]: 'searchAttachment',
  [WORKSPACE_TOOLS.FILESYSTEM.LIST_FILES]: 'listAttachments',
  [WORKSPACE_TOOLS.FILESYSTEM.FILE_STAT]: 'attachmentInfo',
};
const workspace = new Workspace({
  id: 'attachments',
  name: '附件',
  filesystem: new LocalFilesystem({ basePath: full, readOnly: true, instructions: '' }),
  tools: {
    enabled: false,
    ...Object.fromEntries(Object.entries(NAMES).map(([t, n]) => [t, mode === 'Y' ? { enabled: true, name: n } : { enabled: true }])),
  },
});
const note =
  mode === 'Y'
    ? `內容太長（${doc.length.toLocaleString('en-US')} 字），沒有附上全文；全文在附件工作區的 ${FILE}，用 searchAttachment 搜尋、readAttachment 讀需要的部分（路徑只寫檔名）；` +
      '這不是使用者資料夾裡的檔案，不要用 readFile、searchFiles 找。要找第幾條、第幾頁，先用搜尋找到那一行（讀檔工具的行號不是文件裡的條號、頁碼）'
    : `內容太長（${doc.length.toLocaleString('en-US')} 字），沒有附上全文；全文在 ${FILE}，用讀檔、搜尋的工具讀需要的部分；` +
      '要找第幾條、第幾頁，先用搜尋找到那一行（讀檔工具的行號不是文件裡的條號、頁碼）';
const marker = `<附件 name="大附件測試-會議紀錄彙編.txt" file="${FILE}" kind="text" 說明="${note}"/>\n`;

const memory = new Memory({
  storage: new LibSQLStore({ id: 'ws25c', url: 'file:' + path.join(tmp, 'm.db').replace(/\\/g, '/') }),
  options: { messageHistory: { maxTokens: 80_000 } },
});
const agent = new Agent({
  id: 'app',
  name: 'app',
  instructions: '你是使用者的個人助理。用繁體中文（台灣用語）回答，回答簡潔、有條理。',
  model,
  memory,
  workspace,
  tools: appTools,
});
agent.__setLogger?.(noopLogger);

const out = [];
const THREAD = 't-' + mode + '-' + Date.now();
async function ask(label, content, expect) {
  calls.length = 0;
  const t0 = Date.now();
  // 跟 App 一樣：這次才有的資訊用 context 帶（mastra-service.ts runContext）
  const ctx = `（App 附上的資訊，不是使用者說的）現在時間：${new Intl.DateTimeFormat('zh-TW', { dateStyle: 'full', timeStyle: 'short' }).format(new Date())}（時區 Asia/Taipei）。`;
  const r = await agent.generate(content, {
    memory: { thread: THREAD, resource: 'me' },
    context: [{ role: 'user', content: ctx }],
    maxSteps: 20,
  });
  const all = (r.steps ?? []).flatMap((s) => s.toolCalls ?? []).map((c) => {
    const p = c.payload ?? c;
    return `${p.toolName}(${JSON.stringify(p.args ?? p.input).slice(0, 120)})`;
  });
  const ok = expect.map((e) => (r.text.includes(e) ? '✓' : '✗') + e).join(' ');
  console.log(`\n[${mode} ${label}] ${ok}\n  回答：${r.text.trim().replace(/\n+/g, ' ').slice(0, 400)}`);
  console.log(`  步數 ${r.steps?.length}、${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
  for (const c of all) console.log('  工具：' + c);
  out.push({ mode, label, ok, steps: r.steps?.length, tools: all, text: r.text });
}
await ask('①', marker + '這份內容在說上面？', ['會議']);
await ask('②', '員工旅遊去哪裡？哪一天？補助多少？第 598 節誰負責？年終獎金發幾個月？', ['花蓮', '2027/04/17', '3,500', '林雅婷']);
fs.writeFileSync(`spikes/25-workspace-attachments/out-compete-${mode}.json`, JSON.stringify(out, null, 2));
