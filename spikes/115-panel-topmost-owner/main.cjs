// 技術驗證 115：小面板（球的父視窗）設最上層為什麼有時沒有作用
// 執行：node_modules/.bin/electron spikes/115-panel-topmost-owner/main.cjs（約 20 秒，左上角會閃小視窗）
const { app, BrowserWindow } = require('electron');
const koffi = require('koffi');
const u = koffi.load('user32.dll'); const k = koffi.load('kernel32.dll');
const SWP = u.func('bool __stdcall SetWindowPos(intptr_t h, intptr_t after, int x, int y, int cx, int cy, uint32 flags)');
const GetF = u.func('intptr_t __stdcall GetForegroundWindow()');
const GP = u.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t h, void *pid)');
const Ex = u.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t h, int i)');
const h = (w) => Number(w.getNativeWindowHandle().readBigUInt64LE(0));
const topmost = (w) => !!(Number(Ex(h(w), -20)) & 8);
const mine = () => { const b = Buffer.alloc(4); GP(GetF(), b); return b.readUInt32LE(0) === process.pid; };
app.on('window-all-closed', () => {});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const L = 'screen-saver';
const opts = { show: false, width: 200, height: 150, x: 50, y: 50, frame: false, transparent: true, skipTaskbar: true, type: 'toolbar', resizable: false, hasShadow: false };
app.whenReady().then(async () => {
  const count = {};
  for (let i = 0; i < 160; i++) {
    const state = ['沒設', '有設', '被拿掉'][i % 3];
    const fgWant = i % 2; // 0：先讓自己的別的視窗拿焦點；1：不拿
    let o; if (!fgWant) { o = new BrowserWindow({ width: 100, height: 100, x: 300, y: 50 }); o.focus(); }
    const p = new BrowserWindow({ ...opts, alwaysOnTop: state !== '沒設' }); if (state !== '沒設') p.setAlwaysOnTop(true, L);
    const b = new BrowserWindow({ ...opts, parent: p, focusable: false, alwaysOnTop: true }); b.setAlwaysOnTop(true, L); b.showInactive();
    if (state === '被拿掉') SWP(h(p), -2, 0, 0, 0, 0, 0x13);
    await wait(40);
    const fg = mine();
    const r = [topmost(p), topmost(b)];
    p.setAlwaysOnTop(true, L); r.push('設', topmost(p), topmost(b));
    p.show(); r.push('顯示', topmost(p), topmost(b), '前景' + mine());
    const key = `${state}｜設的時候自己在前景=${fg}｜${r.join()}`;
    count[key] = (count[key] ?? 0) + 1;
    p.destroy(); o?.destroy(); await wait(20);
  }
  for (const [a, n] of Object.entries(count).sort()) console.log('R', n, a);
  app.exit(0);
});
