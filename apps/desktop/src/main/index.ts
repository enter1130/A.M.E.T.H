// Main：管理視窗、轉送畫面和 Agent 之間的訊息、啟動和監控 Agent（docs/02 §2.1、03）
import path from 'node:path';
import { app, BrowserWindow, ipcMain, shell, utilityProcess, type IpcMainInvokeEvent } from 'electron';
import { CHANNELS, PRODUCT, RENDERER_FUNCTIONS, type AppInfo, type ChatEvent } from '@projecta/shared';
import { createLogger } from '@projecta/shared/node';
import { AgentHost, IpcError, type AgentProcess } from './agent-host.js';
import { runSelftest } from './selftest.js';

const SELFTEST = process.argv.includes('--selftest');
const DEV = !app.isPackaged;

// ---- 產品名稱設定：名稱、App ID、資料夾名稱都從 product.json 讀（09 §5） ----
app.setName(PRODUCT.name);
// 資料夾名稱自己指定：之後改顯示名稱，資料也不會搬家
app.setPath('userData', path.join(app.getPath('appData'), PRODUCT.dataDir + (SELFTEST ? '-selftest' : '')));
if (process.platform === 'win32') app.setAppUserModelId(PRODUCT.appId);

const logsDir = path.join(app.getPath('userData'), 'logs');
const log = createLogger(logsDir, 'main');

// ---- Agent ----
const host = new AgentHost({
  log,
  fork: () => {
    const child = utilityProcess.fork(path.join(import.meta.dirname, 'agent.js'), [], {
      serviceName: PRODUCT.name + ' Agent',
      // AGENT_DEBUG：開發和自動測試時才開放「當掉」「卡住」等測試功能
      env: { ...process.env, AGENT_LOG_DIR: logsDir, AGENT_DEBUG: DEV || SELFTEST ? '1' : '0' },
    });
    return child as unknown as AgentProcess;
  },
});

const broadcast = (channel: string, payload: unknown) => {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
};
host.on('event', (e: ChatEvent) => broadcast(CHANNELS.chatEvent, e));
host.on('status', (s) => broadcast(CHANNELS.agentStatus, s));

// ---- 畫面送來的請求（03 §3.3） ----
// 只接受自己 App 的頁面：開發時是 electron-vite 的網址，打包後是 out/renderer/index.html
const rendererUrl = process.env['ELECTRON_RENDERER_URL'];
const rendererFile = path.join(import.meta.dirname, '../renderer/index.html');
function isOwnPage(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  if (rendererUrl && url.startsWith(rendererUrl)) return true;
  try {
    return (
      new URL(url).protocol === 'file:' &&
      path.normalize(decodeURIComponent(new URL(url).pathname).replace(/^\/(\w:)/, '$1')) ===
        path.normalize(rendererFile)
    );
  } catch {
    return false;
  }
}

const mainHandlers: Record<string, (args: unknown) => unknown> = {
  'app.info': (): AppInfo => ({
    name: PRODUCT.name,
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron,
  }),
  'app.restartAgent': () => host.restart(),
  'app.openLogsFolder': async () => {
    await shell.openPath(logsDir);
  },
};

ipcMain.handle(CHANNELS.invoke, async (e, fn: string, args: unknown) => {
  if (!isOwnPage(e)) {
    log.warn('拒絕不是自己頁面送來的請求', { fn });
    return { ok: false, error: { code: 'notAllowed', message: '不允許的來源' } };
  }
  if (!(RENDERER_FUNCTIONS as readonly string[]).includes(fn))
    return { ok: false, error: { code: 'notAllowed', message: '不允許的功能' } };
  try {
    const handler = mainHandlers[fn];
    const result = handler ? await handler(args) : await host.request(fn, args); // chat.* 交給 Agent
    return { ok: true, result };
  } catch (err) {
    const code = err instanceof IpcError ? err.code : 'failed';
    return { ok: false, error: { code, message: String((err as Error)?.message ?? err) } };
  }
});

// ---- 視窗 ----
function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 900,
    height: 680,
    title: PRODUCT.name,
    show: !SELFTEST,
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // 不讓頁面跳到別的網址、不開新視窗（08 §1）
  win.webContents.on('will-navigate', (ev) => ev.preventDefault());
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('did-finish-load', () => win.webContents.send(CHANNELS.agentStatus, host.status));
  if (rendererUrl) void win.loadURL(rendererUrl);
  else void win.loadFile(rendererFile);
  return win;
}

app.whenReady().then(async () => {
  log.info('App 啟動', {
    version: app.getVersion(),
    platform: process.platform,
    packaged: app.isPackaged,
    selftest: SELFTEST,
  });
  host.start();
  const win = createWindow();
  if (SELFTEST) {
    const ok = await runSelftest({ host, win, logsDir, debug: (fn) => host.request(fn) });
    host.stop();
    app.exit(ok ? 0 : 1);
  }
});

app.on('before-quit', () => {
  log.info('App 結束');
  host.stop();
});
app.on('window-all-closed', () => app.quit());
