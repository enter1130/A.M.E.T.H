// Main：管理視窗、轉送畫面和 Agent 之間的訊息、啟動和監控 Agent（docs/02 §2.1、03）
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  net,
  protocol,
  ipcMain,
  Menu,
  nativeTheme,
  safeStorage,
  shell,
  utilityProcess,
  type IpcMainInvokeEvent,
} from 'electron';
import {
  ATTACHMENT_SCHEME,
  CHANNELS,
  PRODUCT,
  RENDERER_FUNCTIONS,
  type AppInfo,
  type ChatEvent,
  type McpStatus,
} from '@projecta/shared';
import { checkAccess, createLogger } from '@projecta/shared/node';
import { AgentHost, IpcError, type AgentProcess } from './agent-host.js';
import { attachmentsDir, THREAD_ID_RE } from './attachments.js';
import { createHandlers } from './handlers.js';
import { runSelftest } from './selftest.js';
import { ConfigStore, UserError } from './store/config.js';
import { McpStore } from './store/mcp.js';
import { SecretStore } from './store/secrets.js';

// --selftest：自動測試；跑完會自己用 --selftest-restart 再開一次，檢查重開後還在
const SELFTEST = process.argv.includes('--selftest') || process.argv.includes('--selftest-restart');
const DEV = !app.isPackaged;

// ---- 產品名稱設定：名稱、App ID、資料夾名稱都從 product.json 讀（09 §5） ----
app.setName(PRODUCT.name);
// 資料夾名稱自己指定：之後改顯示名稱，資料也不會搬家
// 開發時可以用 --data-dir=<資料夾> 指定別的資料夾（畫面測試用，不碰使用者真正的資料）；打包後不接受
const devDataDir = !app.isPackaged
  ? process.argv.find((a) => a.startsWith('--data-dir='))?.slice('--data-dir='.length)
  : undefined;
app.setPath(
  'userData',
  devDataDir || path.join(app.getPath('appData'), PRODUCT.dataDir + (SELFTEST ? '-selftest' : '')),
);
if (process.platform === 'win32') app.setAppUserModelId(PRODUCT.appId);

const userData = app.getPath('userData');
// 自動測試第一次啟動：清空測試資料夾，每次都從「第一次開 App」開始（只動 -selftest 資料夾）
if (process.argv.includes('--selftest') && userData.endsWith('-selftest'))
  fs.rmSync(userData, { recursive: true, force: true });
const logsDir = path.join(userData, 'logs');
const log = createLogger(logsDir, 'main');

// ---- 附件的圖片縮圖（10 §6.3）：自訂協定，只開放 attachments/<對話ID>/ 裡的檔案（不用 file://，CSP 不用開放整個磁碟） ----
protocol.registerSchemesAsPrivileged([
  { scheme: ATTACHMENT_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

// ---- Agent ----
/** pdf.js 的 CMap 檔（字型沒內嵌的中文 PDF，spikes/12）：打包後在 resources/pdf-cmaps，開發時在 node_modules */
const pdfCmaps = app.isPackaged
  ? path.join(process.resourcesPath, 'pdf-cmaps')
  : path.resolve(import.meta.dirname, '../../../../node_modules/pdfjs-dist/cmaps');
/** Agent 向 Main 發的請求（03 §3.7）；app ready 後才設定 */
let agentRequests: (fn: string, args: unknown) => Promise<unknown> = async () => {
  throw new Error('App 還沒準備好');
};
const host = new AgentHost({
  log,
  onAgentRequest: (fn, args) => agentRequests(fn, args),
  fork: () => {
    const child = utilityProcess.fork(path.join(import.meta.dirname, 'agent.js'), [], {
      serviceName: PRODUCT.name + ' Agent',
      // AGENT_DEBUG：開發和自動測試時才開放「當掉」「卡住」等測試功能
      env: {
        ...process.env,
        AGENT_LOG_DIR: logsDir,
        AGENT_DATA_DIR: path.join(userData, 'data'),
        AGENT_PDF_CMAPS: pdfCmaps,
        AGENT_DEBUG: DEV || SELFTEST ? '1' : '0',
        // 測試用工具：自動測試時有；開發時可以用環境變數 PROJECTA_TEST_TOOLS=1 打開（畫面測試步數上限用）
        AGENT_TEST_TOOLS: SELFTEST || (DEV && process.env.PROJECTA_TEST_TOOLS === '1') ? '1' : '0',
      },
    });
    return child as unknown as AgentProcess;
  },
});

const broadcast = (channel: string, payload: unknown) => {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(channel, payload);
};
host.on('event', (e: ChatEvent) => broadcast(CHANNELS.chatEvent, e));
host.on('status', (s) => broadcast(CHANNELS.agentStatus, s));

// ---- MCP（07 §7.3、03 §3.8）：Agent 啟動時、設定改變時，把所有個人檔案有啟用的伺服器送給 Agent ----
const mcpStatuses = new Map<string, McpStatus>();
let configureMcp: () => Promise<void> = async () => {};
host.on('mcpStatus', (s: McpStatus) => {
  mcpStatuses.set(s.serverId, s);
  broadcast(CHANNELS.mcpStatus, s);
  if (s.state === 'error') log.warn('MCP 伺服器連線失敗'); // 不記名稱和原因（可能含路徑）
});
host.on('status', (s) => {
  if (s === 'running')
    void configureMcp().catch((e: unknown) => log.error('MCP 設定送不出去', { name: (e as Error)?.name }));
  else mcpStatuses.clear();
});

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

// 設定和機密：app ready 之後才能用 safeStorage，所以在 whenReady 裡建立
let handlers: Record<string, (args: unknown) => unknown> = {};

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
    const handler = mainHandlers[fn] ?? handlers[fn];
    if (!handler) return { ok: false, error: { code: 'unknownFunction', message: '沒有這個功能' } };
    return { ok: true, result: await handler(args) };
  } catch (err) {
    const code = err instanceof IpcError ? err.code : 'failed';
    if (!(err instanceof IpcError) && !(err instanceof UserError))
      log.error('處理請求時出錯', { fn, name: (err as Error)?.name });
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
  // 機密：先暖機再逐筆解密；解不開的刪掉並記下是哪個提供者（08 §5，不記內容）
  const secrets = new SecretStore(path.join(userData, 'secrets.bin'), safeStorage);
  const loaded = secrets.load();
  const cfg = new ConfigStore(userData, secrets);
  const clearedNames = cfg.markClearedSecrets(loaded.cleared);
  if (clearedNames.length) log.warn('API Key 解不開，已清除，需要重新輸入', { providers: clearedNames });
  if (loaded.unavailable) log.warn('目前無法使用系統的加密功能，機密暫時讀不到');
  // 外觀（10 §4.7）：Electron 的 nativeTheme 讓所有視窗的「淺色 / 深色」跟著換
  nativeTheme.themeSource = cfg.getSettings().appearance;
  const mcp = new McpStore(userData, secrets);
  configureMcp = async () => {
    if (host.status !== 'running') return; // Agent 啟動後會再送一次
    const ids = [...cfg.mcpEnabledAnywhere()].filter((id) => mcp.has(id));
    for (const id of mcpStatuses.keys()) if (!ids.includes(id)) mcpStatuses.delete(id);
    await host.request('mcp.configure', { servers: mcp.configs(ids) });
  };
  if (host.status === 'running') void configureMcp().catch(() => {});
  handlers = createHandlers({
    host,
    cfg,
    mcp,
    mcpStatus: (id) => mcpStatuses.get(id),
    configureMcp: () => configureMcp(),
    log,
    userData,
    onCurrentThreadChanged: (id) => broadcast(CHANNELS.currentThread, id),
    onProfilesChanged: () => broadcast(CHANNELS.profilesChanged, null),
    applyAppearance: (a) => {
      nativeTheme.themeSource = a;
      broadcast(CHANNELS.appearance, a);
    },
    pickFolder: async () => {
      const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0];
      const opts = { title: '選擇要授權的資料夾', properties: ['openDirectory' as const] };
      const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    allowFolderArg: DEV || SELFTEST,
    openPath: (p) => shell.openPath(p),
    showInFolder: (p) => shell.showItemInFolder(p),
  });
  protocol.handle(ATTACHMENT_SCHEME, (req) => {
    const u = new URL(req.url);
    const threadId = u.hostname;
    const file = decodeURIComponent(u.pathname.slice(1));
    if (!THREAD_ID_RE.test(threadId) || !file || file !== path.basename(file)) return new Response('', { status: 404 });
    return net.fetch(pathToFileURL(path.join(attachmentsDir(userData, threadId), file)).toString());
  });
  // Agent 要 Main 代做的事：移到資源回收筒（再檢查一次：送出訊息那個個人檔案的白名單）
  agentRequests = async (fn, args) => {
    if (fn !== 'files.trash') throw new Error('不允許的功能');
    const a = args as { paths?: unknown; resourceId?: string };
    const paths = Array.isArray(a?.paths) ? a.paths.map(String) : [];
    for (const p of paths) {
      const r = checkAccess(p, cfg.folders(String(a?.resourceId ?? '')), userData);
      if (!r.ok) throw new Error(r.reason);
      await shell.trashItem(r.real);
    }
    log.info('移到資源回收筒', { count: paths.length });
    return { trashed: paths.length };
  };
  // 不用 Electron 預設的選單列（File、Edit…）；macOS 留著系統需要的應用程式選單
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);

  host.start();
  const win = createWindow();
  if (SELFTEST) {
    const ok = await runSelftest({ host, win, logsDir, userData, debug: (fn) => host.request(fn) });
    host.stop();
    app.exit(ok ? 0 : 1);
  }
});

app.on('before-quit', () => {
  log.info('App 結束');
  host.stop();
});
app.on('window-all-closed', () => app.quit());
