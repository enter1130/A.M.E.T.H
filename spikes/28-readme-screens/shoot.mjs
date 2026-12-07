// 技術驗證 28：README 的截圖（2026-12-07，使用者選「用假資料拍」）
// 用暫存資料夾（--data-dir）開 App，接自己的假 LLM（回答事先寫好），透過 Electron 的除錯埠操作畫面、截圖。
// 不碰使用者真正的資料，也不連公司的 LLM 伺服器。
// 執行：先在 apps/desktop 跑過 electron-vite build（out/ 要是最新的），再在專案根目錄 node spikes/28-readme-screens/shoot.mjs
import { execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ELECTRON = require('electron');
const APP = path.resolve('apps/desktop');
const OUT = path.resolve('spikes/28-readme-screens/out');
const PORT = 9339;
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- 假 LLM（OpenAI 相容，串流）----------
const ANSWER_QUOTE =
  '11 月共有 **6 份報價單**，總金額是 **NT$ 128,400**。\n\n' +
  '| 客戶 | 報價單 | 金額 |\n|---|---|---|\n| ○○科技 | 2 份 | NT$ 52,000 |\n| △△貿易 | 1 份 | NT$ 31,500 |\n| □□工業 | 3 份 | NT$ 44,900 |\n\n' +
  '金額最高的是 ○○科技。要我把這張表存成 Excel 可以開的 CSV 嗎？';
const ANSWER_HELLO = '我在。可以幫你找檔案、讀 PDF、整理資料夾，也可以在指定的時間提醒你。';

const llm = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
  const url = (req.url ?? '').replace(/\?.*$/, '');
  const json = (o) => (res.writeHead(200, { 'content-type': 'application/json' }), res.end(JSON.stringify(o)));
  if (req.method === 'GET' && url.endsWith('/models')) return json({ object: 'list', data: [{ id: 'demo-model', object: 'model' }] });
  const messages = body.messages ?? [];
  const lastUser = [...messages].reverse().find((m) => m.role === 'user');
  const text = typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content ?? '');
  const usage = { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 };
  if (!body.stream)
    return json({
      id: 'x',
      object: 'chat.completion',
      choices: [{ index: 0, message: { role: 'assistant', content: text.includes('發票') ? '整理發票' : text.includes('報價單') ? '11 月報價單統計' : '打招呼' }, finish_reason: 'stop' }],
      usage,
    });
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (delta, finish = null) =>
    res.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', model: 'demo-model', choices: [{ index: 0, delta, finish_reason: finish }], ...(finish ? { usage } : {}) })}\n\n`);
  const end = () => res.end('data: [DONE]\n\n');
  const tools = (body.tools ?? []).map((t) => t.function?.name);
  // 整理發票：先列出下載資料夾、再搬移（會跳確認卡）
  if (text.includes('發票') && tools.length) {
    const after = messages.slice(messages.lastIndexOf(lastUser) + 1).filter((m) => m.role === 'tool').length;
    const list = tools.find((n) => /list_files$/.test(n));
    const calls = [
      { name: list, args: { path: '/下載' } },
      {
        name: 'moveFiles',
        args: { items: ['發票-11-03.pdf', '發票-11-12.pdf', '發票-11-27.pdf'].map((f) => ({ from: `/下載/${f}`, to: '/下載/發票' })) },
      },
    ];
    const next = calls[after];
    if (next) {
      send({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${after}`, type: 'function', function: { name: next.name, arguments: JSON.stringify(next.args) } }] });
      send({}, 'tool_calls');
      return end();
    }
  }
  const answer = text.includes('報價單') ? ANSWER_QUOTE : ANSWER_HELLO;
  send({ role: 'assistant', content: '' });
  for (const p of answer.match(/.{1,6}/gsu) ?? []) send({ content: p });
  send({}, 'stop');
  end();
});
await new Promise((r) => llm.listen(0, '127.0.0.1', r));
const LLM_URL = `http://127.0.0.1:${llm.address().port}/v1`;

// ---------- 暫存資料 ----------
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ameth-readme-'));
const dataDir = path.join(root, 'data');
const dl = path.join(root, 'demo', '下載');
fs.mkdirSync(dl, { recursive: true });
for (const f of ['發票-11-03.pdf', '發票-11-12.pdf', '發票-11-27.pdf', '報價單-11月.xlsx', '會議紀錄.docx']) fs.writeFileSync(path.join(dl, f), 'demo');

// ---------- 開 App、除錯埠 ----------
let proc;
const launch = () => {
  proc = spawn(ELECTRON, [APP, `--data-dir=${dataDir}`, `--remote-debugging-port=${PORT}`], { stdio: 'ignore' });
};
const quit = async () => {
  try {
    execSync(`taskkill /PID ${proc.pid} /T /F`, { stdio: 'ignore' });
  } catch {}
  await sleep(1500);
};
const targets = async () => {
  try {
    return await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
  } catch {
    return [];
  }
};
const page = async (name, ms = 30_000) => {
  for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(300)) {
    const t = (await targets()).find((x) => x.type === 'page' && new URL(x.url).pathname.endsWith(`/${name}.html`));
    if (t) return connect(t.webSocketDebuggerUrl);
  }
  throw new Error(`找不到畫面 ${name}`);
};
function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id && waiting.has(d.id)) waiting.get(d.id)(d), waiting.delete(d.id);
  };
  const ready = new Promise((r) => (ws.onopen = r));
  const send = async (method, params = {}) => {
    await ready;
    const n = ++id;
    ws.send(JSON.stringify({ id: n, method, params }));
    const d = await new Promise((r) => waiting.set(n, r));
    if (d.error) throw new Error(`${method}: ${d.error.message}`);
    return d.result;
  };
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? 'evaluate 失敗');
    return r.result.value;
  };
  const until = async (expr, ms = 20_000) => {
    for (const t0 = Date.now(); Date.now() - t0 < ms; await sleep(250)) if (await evaluate(expr)) return;
    throw new Error(`等不到：${expr}`);
  };
  const shot = async (file, clip) => {
    const r = await send('Page.captureScreenshot', { format: 'png', ...(clip ? { clip: { ...clip, scale: 1 } } : {}) });
    fs.writeFileSync(path.join(OUT, file), Buffer.from(r.data, 'base64'));
    console.log('截圖', file);
  };
  return { send, evaluate, until, shot, close: () => ws.close() };
}
// 畫面大小固定、2 倍解析度（README 上看起來比較清楚）
const resize = async (p, width, height) => {
  await p.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false });
  await sleep(600);
};
const typeAndSend = async (p, text) => {
  await p.evaluate(`document.querySelector('textarea')?.focus(), true`);
  await p.send('Input.insertText', { text });
  await sleep(200);
  await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
};

try {
  // 第 1 次：設定精靈
  launch();
  let main = await page('index');
  await resize(main, 1000, 640);
  await main.evaluate(`window.ameth.app.setAppearance('light')`);
  await main.until(`!!document.querySelector('.ob.on')`);
  await sleep(1500);
  await main.shot('onboarding.png');
  // 用畫面的 API 做完設定精靈（跟按按鈕走同一條路）
  await main.evaluate(`(async () => {
    const a = window.ameth;
    const pid = await a.providers.save({ kind: 'openai-compatible', name: '示範模型', url: ${JSON.stringify(LLM_URL)} });
    await a.providers.setApiKey(pid, 'demo');
    await a.providers.setModel({ providerId: pid, model: 'demo-model', vision: true, reasoning: false });
    const pr = await a.profiles.getCurrent();
    await a.profiles.update({ id: pr.id, nickname: '小明' });
    await a.app.finishOnboarding();
    return true;
  })()`);
  main.close();
  await quit();

  // 授權資料夾：設定頁是用系統的選資料夾視窗加，腳本按不了，直接寫進暫存資料夾的 profiles.json
  const pf = path.join(dataDir, 'profiles.json');
  const prof = JSON.parse(fs.readFileSync(pf, 'utf8'));
  const list = Array.isArray(prof.profiles) ? prof.profiles : Object.values(prof.profiles ?? {});
  for (const p of list) p.folders = [fs.realpathSync.native(dl)];
  fs.writeFileSync(pf, JSON.stringify(prof, null, 2));

  // 第 2 次：對話
  launch();
  main = await page('index');
  await resize(main, 1000, 640);
  await main.until(`!!document.querySelector('textarea') && !document.querySelector('textarea').disabled`);
  // 等助理啟動好（輸入欄上方沒有「助理重新啟動中…」）
  await main.until(`!document.body.innerText.includes('重新啟動中')`, 30_000);
  console.log('授權資料夾', await main.evaluate(`window.ameth.folders.list()`));
  await sleep(2000);
  await main.shot('hello.png');
  globalThis.debugPage = main;
  await typeAndSend(main, '幫我算一下 11 月的報價單總金額，列出前幾名客戶');
  await main.until(`document.body.innerText.includes('CSV 嗎')`);
  await sleep(2500);
  await main.shot('chat.png');

  // 新對話：整理發票（確認卡）
  await main.evaluate(`[...document.querySelectorAll('button')].find((b) => (b.title || b.getAttribute('aria-label') || b.textContent).includes('新對話'))?.click(), true`);
  await sleep(1000);
  await typeAndSend(main, '把下載資料夾裡的發票都搬到「發票」資料夾');
  await main.until(`document.body.innerText.includes('允許')`, 30_000);
  await sleep(1500);
  // 只截對話區（側欄的新對話還在「正在產生標題…」）
  const area = await main.evaluate(`(() => { const r = document.querySelector('.win .chead')?.parentElement?.getBoundingClientRect(); return r && { x: r.x, y: 0, width: r.width, height: 470 }; })()`);
  await main.shot('confirm.png', area ?? undefined);

  // 懸浮球的小面板
  const ball = await page('ball');
  await ball.evaluate(`window.ameth.ball.click(), true`);
  const panel = await page('panel');
  await sleep(2000);
  await panel.shot('panel.png');
  console.log('完成，截圖在', OUT);
} catch (e) {
  console.error('失敗：', e.message);
  await globalThis.debugPage?.shot('debug-failed.png').catch(() => {});
  process.exitCode = 1;
} finally {
  await quit();
  llm.close();
  fs.rmSync(root, { recursive: true, force: true });
}
