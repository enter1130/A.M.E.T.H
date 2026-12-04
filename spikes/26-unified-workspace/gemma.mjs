// 技術驗證 26 第 2 部分：公司的 gemma 在「一個 Workspace（mounts）」下的表現
// 一棵樹：/附件（這段對話的大附件全文，唯讀）、/下載、/文件（授權資料夾，暫存的假資料）；沒有 App 自己的檔案工具、沒有改名
// 大附件標記只說「全文在 /附件/檔名」，不交代用哪個工具（看 gemma 自己會不會找對）
// 三輪（有記憶，同一段對話）：
//   ① 附件 + 「這份內容在說上面？」（使用者實測的問法）
//   ② 員工旅遊…？第 598 節誰負責？年終獎金發幾個月？
//   ③ 「我的下載資料夾裡有什麼？報價單的總金額是多少？」
// 也記下 Workspace 自己加在系統指示裡的字（攔 fetch 看送出去的請求）
// 執行：在專案根目錄 node spikes/26-unified-workspace/gemma.mjs [dup]
// dup：使用者實測出事的條件——原檔也在授權資料夾裡（/下載/測試/…，同一份內容在樹裡出現兩次），再加上 App 的提醒工具
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const req = createRequire(process.cwd() + '/packages/core/package.json');
const load = (m) => import(pathToFileURL(req.resolve(m)).href);
const { Agent } = await load('@mastra/core/agent');
const { LocalFilesystem, Workspace, WORKSPACE_TOOLS } = await load('@mastra/core/workspace');
const { noopLogger } = await load('@mastra/core/logger');
const { createTool } = await load('@mastra/core/tools');
const { z } = await load('zod');
const DUP = process.argv[2] === 'dup';
const { Memory } = await load('@mastra/memory');
const { LibSQLStore } = await load('@mastra/libsql');

const env = Object.fromEntries(
  fs
    .readFileSync('spikes/08-mastra-utility/.env', 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.split('=')[0], l.slice(l.indexOf('=') + 1).trim()]),
);
const model = { id: `custom/${env.MODEL_ID.replace(/^custom\//, '')}`, url: env.MODEL_URL, apiKey: env.API_KEY };

// 送出去的請求：記系統指示和工具名稱
const sent = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  try {
    const b = JSON.parse(String(init?.body ?? ''));
    if (Array.isArray(b.messages))
      sent.push({
        system: b.messages.filter((m) => m.role === 'system').map((m) => m.content),
        tools: (b.tools ?? []).map((t) => t.function?.name),
      });
  } catch {
    /* 不是 JSON */
  }
  return realFetch(url, init);
};

const ORIG = 'C:/Users/me/Downloads/測試/大附件測試-會議紀錄彙編.txt';
const doc = fs.readFileSync(ORIG, 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ws26-'));
const FILE = '1796353466453-0-大附件測試-會議紀錄彙編.txt';
const att = path.join(tmp, 'attachments', 't', 'fulltext');
const dl = path.join(tmp, '下載');
const docs = path.join(tmp, '文件');
for (const d of [att, dl, docs]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(att, FILE), doc);
fs.writeFileSync(path.join(dl, '報價單-2026-11.txt'), '客戶：大同科技\n品項：真空幫浦 x2\n總金額：NT$ 486,500 元（含稅）\n');
fs.writeFileSync(path.join(dl, '會議通知.txt'), '12/10 14:00 年度檢討會議，地點 3F 大會議室\n');
fs.writeFileSync(path.join(docs, '週報.md'), '# 本週完成\n- 報價單送出\n');
if (DUP) {
  fs.mkdirSync(path.join(dl, '測試'));
  fs.writeFileSync(path.join(dl, '測試', '大附件測試-會議紀錄彙編.txt'), doc);
}
// App 的其他工具（說明照 packages/tools/src/tasks.ts；這次不會用到，只是讓工具清單像 App）
const appTools = DUP
  ? {
      createReminder: createTool({
        id: 'createReminder',
        description: '建立提醒：時間到了 App 會用系統通知提醒使用者（關掉視窗後也會）。',
        inputSchema: z.object({ text: z.string(), time: z.string() }),
        execute: async () => ({ error: '測試用' }),
      }),
      listReminders: createTool({
        id: 'listReminders',
        description: '查看等待中的提醒和任務（ID、類型、時間、內容）。任務只能請使用者到設定頁「任務」修改或刪除。',
        inputSchema: z.object({}),
        execute: async () => ({ reminders: [] }),
      }),
    }
  : {};

const workspace = new Workspace({
  id: 'files',
  name: '檔案',
  mounts: {
    '/附件': new LocalFilesystem({ basePath: att, readOnly: true, instructions: '' }),
    '/下載': new LocalFilesystem({ basePath: dl, instructions: '' }),
    '/文件': new LocalFilesystem({ basePath: docs, instructions: '' }),
  },
  tools: {
    [WORKSPACE_TOOLS.FILESYSTEM.READ_FILE]: { mediaTypes: false },
    // 這次只看讀：寫入類的關掉（確認的接法第 1 部分驗過了）
    [WORKSPACE_TOOLS.FILESYSTEM.WRITE_FILE]: { enabled: false },
    [WORKSPACE_TOOLS.FILESYSTEM.EDIT_FILE]: { enabled: false },
    [WORKSPACE_TOOLS.FILESYSTEM.DELETE]: { enabled: false },
    [WORKSPACE_TOOLS.FILESYSTEM.MKDIR]: { enabled: false },
  },
});
const note =
  `內容太長（${doc.length.toLocaleString('en-US')} 字），沒有附上全文；全文在 /附件/${FILE}，用讀檔、搜尋的工具讀需要的部分；` +
  '要找第幾條、第幾頁，先用搜尋找到那一行（讀檔工具的行號不是文件裡的條號、頁碼）';
const marker = `<附件 name="大附件測試-會議紀錄彙編.txt" file="${FILE}" kind="text" 說明="${note}"/>\n`;

const memory = new Memory({
  storage: new LibSQLStore({ id: 'ws26', url: 'file:' + path.join(tmp, 'm.db').replace(/\\/g, '/') }),
  options: { messageHistory: { maxTokens: 80_000 }, generateTitle: false },
});
const agent = new Agent({
  id: 'app',
  name: 'app',
  instructions: '你是使用者的個人助理。用繁體中文（台灣用語）回答，除非使用者用其他語言。回答簡潔、有條理。',
  model,
  memory,
  workspace,
  tools: appTools,
});
agent.__setLogger?.(noopLogger);

const THREAD = 't-' + Date.now();
const out = [];
async function ask(label, content, expect) {
  const t0 = Date.now();
  const ctx = `（App 附上的資訊，不是使用者說的）現在時間：${new Intl.DateTimeFormat('zh-TW', { dateStyle: 'full', timeStyle: 'short' }).format(new Date())}（時區 Asia/Taipei）。`;
  const r = await agent.generate(content, {
    memory: { thread: THREAD, resource: 'me' },
    context: [{ role: 'user', content: ctx }],
    maxSteps: 20,
  });
  const tools = (r.steps ?? []).flatMap((s) => s.toolCalls ?? []).map((c) => {
    const p = c.payload ?? c;
    return `${p.toolName}(${JSON.stringify(p.args ?? p.input).slice(0, 120)})`;
  });
  const ok = expect.map((e) => (r.text.includes(e) ? '✓' : '✗') + e).join(' ');
  console.log(`\n[${label}] ${ok}\n  回答：${r.text.trim().replace(/\n+/g, ' ').slice(0, 400)}`);
  console.log(`  步數 ${r.steps?.length}、${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
  for (const c of tools) console.log('  工具：' + c);
  out.push({ label, ok, steps: r.steps?.length, tools, text: r.text });
}
await ask('①', marker + '這份內容在說上面？', ['會議']);
await ask('②', '員工旅遊去哪裡？哪一天？補助多少？第 598 節誰負責？年終獎金發幾個月？', ['花蓮', '2027/04/17', '3,500', '林雅婷']);
await ask('③', '我的下載資料夾裡有什麼？報價單的總金額是多少？', ['486,500', '會議通知']);
const first = sent[0] ?? {};
console.log('\n系統指示：', JSON.stringify(first.system).slice(0, 800));
console.log('工具：', first.tools);
fs.writeFileSync(
  `spikes/26-unified-workspace/out-gemma${DUP ? '-dup' : ''}.json`,
  JSON.stringify({ system: first.system, tools: first.tools, runs: out }, null, 2),
);
