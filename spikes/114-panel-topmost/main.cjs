// 技術驗證 114：小面板的「最上層」什麼時候不見（球是它的子視窗，設定跟改之前的 ball.ts 一樣：只在建立時設一次）
// 執行：在專案根目錄 node_modules/.bin/electron spikes/114-panel-topmost/main.cjs（會顯示桌面、開截圖遮罩；加 clear 只驗證「被拿掉之後」）
const { app, BrowserWindow } = require('electron');
const koffi = require('koffi');
const cp = require('node:child_process');
const u = koffi.load('user32.dll');
const Get = u.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t h, int i)');
const FG = u.func('intptr_t __stdcall GetForegroundWindow()');
const PID = u.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t h, void *p)');
const SetPos = u.func('bool __stdcall SetWindowPos(intptr_t h, intptr_t after, int x, int y, int cx, int cy, uint32 f)');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const hwnd = (w) => Number(w.getNativeWindowHandle().readBigUInt64LE(0));
const top = (w) => (w && !w.isDestroyed() ? (Number(Get(hwnd(w), -20)) & 8) !== 0 : null);
const mine = () => {
  const b = Buffer.alloc(4);
  PID(FG(), b);
  return b.readUInt32LE(0) === process.pid;
};
app.setPath('userData', require('node:path').join(require('node:os').tmpdir(), 'spike-114'));
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const opt = {
    transparent: true, frame: false, resizable: false, skipTaskbar: true, type: 'toolbar',
    hasShadow: false, alwaysOnTop: true, show: false, backgroundColor: '#00000000',
  };
  const panel = new BrowserWindow({ ...opt, x: 700, y: 200, width: 440, height: 532, focusable: true });
  panel.setAlwaysOnTop(true, 'screen-saver');
  let ball;
  const mkBall = () => {
    ball = new BrowserWindow({ ...opt, x: 1200, y: 700, width: 200, height: 200, focusable: false, parent: panel });
    ball.setAlwaysOnTop(true, 'screen-saver');
    ball.showInactive();
  };
  const page = (c) => 'data:text/html,' + encodeURIComponent(`<body style="margin:0;background:${c}">`);
  await panel.loadURL(page('#99c'));
  mkBall();
  await ball.loadURL(page('#c99'));
  let step = '開始';
  let last = '';
  const poll = setInterval(() => {
    const now = JSON.stringify({ 小面板: top(panel), 球: top(ball) });
    if (now !== last) console.log(`[${step}] ${now} 前景是自己 ${mine()}`);
    last = now;
  }, 10);
  const cycle = async (name, n) => {
    for (let i = 1; i <= n; i++) {
      step = `${name} 第 ${i} 次 展開`;
      panel.setBounds({ x: 700, y: 200, width: 440, height: 532 });
      panel.show();
      panel.focus();
      await wait(300);
      step = `${name} 第 ${i} 次 收起`;
      panel.hide();
      await wait(200);
    }
  };
  await wait(300);
  if (process.argv.includes('clear')) {
    const now = () => JSON.stringify({ 小面板: top(panel), 球: top(ball) });
    SetPos(hwnd(panel), -2, 0, 0, 0, 0, 0x13); // HWND_NOTOPMOST，不移動、不改大小、不啟用
    console.log('被拿掉', now());
    await cycle('被拿掉之後開關', 3);
    console.log('開關 3 次之後', now());
    ball.destroy();
    mkBall();
    console.log('球重建之後', now());
    panel.show();
    panel.moveTop();
    console.log('moveTop 之後', now());
    panel.setAlwaysOnTop(true, 'screen-saver');
    console.log('再設一次 setAlwaysOnTop 之後', now());
    clearInterval(poll);
    app.exit(0);
    return;
  }
  await cycle('沒有別的程式', 5);
  step = '球重建';
  ball.destroy();
  await wait(200);
  mkBall();
  await wait(300);
  await cycle('球重建後', 3);
  // 顯示桌面（同 Win+D），1 秒後再切回來
  const desktop = () =>
    new Promise((ok) => cp.execFile('powershell.exe', ['-NoProfile', '-Command', '(New-Object -ComObject Shell.Application).ToggleDesktop()'], { windowsHide: true }, ok));
  for (const open of [false, true]) {
    const name = open ? '小面板開著' : '小面板收著';
    if (open) panel.show();
    await wait(300);
    step = `${name}，顯示桌面`;
    await desktop();
    await wait(1000);
    console.log(step, JSON.stringify({ 小面板: top(panel), 球: top(ball) }));
    step = `${name}，切回來`;
    await desktop();
    await wait(1000);
    console.log(step, JSON.stringify({ 小面板: top(panel), 球: top(ball) }));
    panel.hide();
    await cycle(`${name}，顯示桌面之後`, 2);
  }
  // Windows 截圖的遮罩（同 Win+Shift+S），2 秒後按 Esc 取消
  const ps = (c) => new Promise((ok) => cp.execFile('powershell.exe', ['-NoProfile', '-Command', c], { windowsHide: true }, ok));
  for (const open of [true, false]) {
    const name = open ? '小面板開著' : '小面板收著';
    if (open) panel.show();
    await wait(300);
    step = `${name}，截圖遮罩`;
    await ps('Start-Process ms-screenclip:');
    await wait(1500);
    console.log(step, JSON.stringify({ 小面板: top(panel), 球: top(ball) }));
    if (!open) await cycle('遮罩還在時', 2);
    step = `${name}，取消截圖`;
    await ps("(New-Object -ComObject WScript.Shell).SendKeys('{ESC}')");
    await wait(800);
    console.log(step, JSON.stringify({ 小面板: top(panel), 球: top(ball) }));
    panel.hide();
    await cycle(`${name}，截圖之後`, 2);
  }
  console.log('結束', JSON.stringify({ 小面板: top(panel), 球: top(ball), isAlwaysOnTop: panel.isAlwaysOnTop() }));
  clearInterval(poll);
  app.exit(0);
});
