// 技術驗證 22 第 3 段：hide() 再顯示後，接滑鼠的子視窗（Chrome_RenderWidgetHostHWND）還在不在。把球的視窗設定一個一個加回去
// 執行：在專案根目錄 npx electron spikes/22-ball-window/repro.cjs（會把游標移到 (380, 370) 一下）
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('child_process');
const path = require('path');
const PS = path.join(__dirname, 'childvis.ps1');
const vis = (w) => execFileSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', PS, w.getNativeWindowHandle().readBigUInt64LE(0).toString()]).toString().trim();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const BASE = { transparent: true, frame: false, backgroundColor: '#00000000', type: 'toolbar', focusable: false, alwaysOnTop: true };
const FULL = { ...BASE, resizable: false, skipTaskbar: true, hasShadow: false, webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false } };
const VARIANTS = [
  { name: '+resizable:false', opts: { ...BASE, resizable: false } },
  { name: '+skipTaskbar', opts: { ...BASE, skipTaskbar: true } },
  { name: '+hasShadow:false', opts: { ...BASE, hasShadow: false } },
  { name: '+backgroundThrottling:false', opts: { ...BASE, webPreferences: { backgroundThrottling: false } } },
  { name: '+screen-saver', opts: BASE, ss: true },
  { name: '全部設定', opts: FULL, ss: true },
  { name: '全部設定＋點穿', opts: FULL, ss: true, ignore: true },
  { name: '全部設定＋滑動後藏', opts: FULL, ss: true, slide: true },
];
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  for (const v of VARIANTS) {
    const w = new BrowserWindow({ width: 160, height: 140, x: 300, y: 300, show: false, ...v.opts });
    if (v.ss) w.setAlwaysOnTop(true, 'screen-saver');
    if (v.ignore) w.setIgnoreMouseEvents(true);
    await w.loadURL('data:text/html,<body style="background:rgba(200,0,0,.5)">x</body>');
    w.showInactive();
    await wait(1500);
    const before = vis(w);
    if (v.slide) for (let i = 0; i < 40; i++) { w.setBounds({ x: 300 + i * 3, y: 300, width: 160, height: 140 }); await wait(16); }
    w.hide();
    await wait(300);
    w.setBounds({ x: 300, y: 300, width: 160, height: 140 });
    w.showInactive();
    await wait(600);
    if (v.ignore) w.setIgnoreMouseEvents(false);
    console.log(`${v.name}｜顯示前 ${before}｜藏起再顯示後 ${vis(w)}`);
    w.destroy();
  }
  app.quit();
});
