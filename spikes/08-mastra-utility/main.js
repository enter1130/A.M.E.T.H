// 技術驗證 #8：Main 用 utilityProcess 啟動 Agent，轉送訊息；Agent 結束時自動重啟
// 一般模式：開視窗手動測；加 --selftest：自動跑完全部檢查、寫結果、結束
const { app, BrowserWindow, utilityProcess, ipcMain } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

// .env：開發時在這個資料夾；打包後放在 exe 旁邊。只在本機，不進版本控制
for (const p of [path.join(__dirname, '.env'), path.join(path.dirname(process.execPath), '.env')]) {
  if (fs.existsSync(p)) { require('dotenv').config({ path: p, quiet: true }); break; }
}

const SELFTEST = process.argv.includes('--selftest');
let agent = null, win = null, quitting = false;
const listeners = new Set();
const log = (...a) => { const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' '); console.log(s); win?.webContents.send('log', s); };

function forkAgent() {
  const dataDir = path.join(app.getPath('userData'), 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  agent = utilityProcess.fork(path.join(__dirname, 'agent.mjs'), [], {
    serviceName: 'projecta-agent',
    env: { ...process.env, SPIKE_DATA_DIR: dataDir },
    stdio: 'pipe',
  });
  agent.stderr?.on('data', (d) => log('[agent stderr]', String(d).trim().slice(0, 500)));
  agent.on('message', (m) => { if (m.ev === 'ready' || m.ev === 'fatal' || m.ev === 'recall' || m.ev === 'done' || m.ev === 'error') log('[agent]', m); listeners.forEach((f) => f(m)); });
  agent.on('exit', (code) => {
    log('[main] Agent 結束，code =', code);
    listeners.forEach((f) => f({ ev: 'exit', code }));
    if (!quitting) setTimeout(forkAgent, 300); // 自動重啟
  });
}
const send = (m) => agent.postMessage(m);
const waitFor = (pred, ms = 20000) => new Promise((res, rej) => {
  const f = (m) => { if (pred(m)) { listeners.delete(f); clearTimeout(t); res(m); } };
  const t = setTimeout(() => { listeners.delete(f); rej(new Error('逾時')); }, ms);
  listeners.add(f);
});

async function selftest() {
  const R = [];
  const check = (name, ok, detail) => { R.push({ name, ok, detail }); log(ok === null ? '－' : ok ? '✔' : '✘', name, detail ?? ''); };
  const thread = 'selftest-' + Date.now();
  try {
    const ready = await waitFor((m) => m.ev === 'ready' || m.ev === 'fatal', 30000);
    check('1. Agent 在 utilityProcess 啟動', ready.ev === 'ready', ready);
    if (ready.ev !== 'ready') throw new Error('Agent 沒有啟動');

    // 2. 串流事件（假模型，含一次工具呼叫）
    send({ cmd: 'send', id: 'a', text: '現在幾點？', threadId: thread });
    const a = await waitFor((m) => m.id === 'a' && (m.ev === 'done' || m.ev === 'error'));
    check('2. 收到串流事件（含工具呼叫）', a.ev === 'done' && (a.counts['text-delta'] || 0) > 0 && (a.counts['tool-call'] || 0) > 0 && (a.counts['tool-result'] || 0) > 0, { counts: a.counts, text: a.text, message: a.message });

    // 3. 中止：慢回答開始後 400ms 中止，應該很快停下來
    send({ cmd: 'send', id: 'b', text: '請慢慢寫一段很長的回答', threadId: thread });
    await waitFor((m) => m.id === 'b' && m.ev === 'text-delta');
    const tAbort = Date.now();
    send({ cmd: 'abort', id: 'b' });
    const b = await waitFor((m) => m.id === 'b' && (m.ev === 'done' || m.ev === 'error'));
    const stopMs = Date.now() - tAbort;
    check('3. AbortSignal 中止', b.aborted && stopMs < 1500 && (b.counts['text-delta'] || 0) < 150, { stopMs, deltas: b.counts['text-delta'], ev: b.ev, message: b.message });

    // 4. 對話紀錄存進 LibSQL
    send({ cmd: 'recall', threadId: thread });
    const r1 = await waitFor((m) => m.ev === 'recall');
    check('4. 對話紀錄存進資料庫', !r1.error && r1.count >= 2, r1);

    // 5. Agent 當掉：Main 收到通知、自動重啟；重啟後紀錄還在
    send({ cmd: 'crash' });
    const ex = await waitFor((m) => m.ev === 'exit');
    const ready2 = await waitFor((m) => m.ev === 'ready', 30000);
    check('5. Agent 當掉時 Main 收到通知並自動重啟', ex.code !== 0 && ready2.ev === 'ready', { exitCode: ex.code, newPid: ready2.pid });
    send({ cmd: 'recall', threadId: thread });
    const r2 = await waitFor((m) => m.ev === 'recall');
    check('6. 重啟後對話紀錄還在', !r2.error && r2.count === r1.count, { before: r1.count, after: r2.count });

    // 7. 真的模型（有 .env 才測）
    if (ready2.real) {
      send({ cmd: 'send', id: 'c', text: '用一句話說你好', threadId: thread + '-real', real: true });
      const c = await waitFor((m) => m.id === 'c' && (m.ev === 'done' || m.ev === 'error'), 60000);
      check('7. 真的模型串流回答', c.ev === 'done' && c.text.length > 0, { ms: c.ms, text: c.text, message: c.message });
    } else check('7. 真的模型串流回答', null, '略過：沒有 .env（MODEL_ID、API_KEY）');
  } catch (err) {
    check('測試中斷', false, String(err.message || err));
  }
  const out = { when: new Date().toISOString(), packaged: app.isPackaged, electron: process.versions.electron, results: R };
  const file = path.join(app.getPath('userData'), 'selftest.json');
  fs.writeFileSync(file, JSON.stringify(out, null, 2));
  log('結果寫到', file);
  quitting = true;
  agent?.kill();
  app.exit(R.every((x) => x.ok !== false) ? 0 : 1);
}

app.whenReady().then(() => {
  forkAgent();
  if (SELFTEST) { selftest(); return; }
  win = new BrowserWindow({ width: 760, height: 560, webPreferences: { nodeIntegration: true, contextIsolation: false } });
  win.loadFile(path.join(__dirname, 'index.html'));
  ipcMain.on('cmd', (_e, m) => send(m));
  listeners.add((m) => win?.webContents.send('ev', m));
});
app.on('before-quit', () => { quitting = true; });
app.on('window-all-closed', () => app.quit());
