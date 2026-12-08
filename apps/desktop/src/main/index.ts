// Main：管理視窗、轉送畫面和 Agent 之間的訊息、啟動和監控 Agent（docs/02 §2.1、03）
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  net,
  protocol,
  ipcMain,
  Menu,
  nativeTheme,
  Notification,
  powerMonitor,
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
  fmtTaskTime,
  fmtTrigger,
  isReminder,
  taskName,
  type Reminder,
  type AppInfo,
  type ChatEvent,
  type ChatEventBody,
  type ChatSent,
  type McpStatus,
  type NavigateTo,
  type SkillDraft,
  type SuspendedRun,
  type BallSkin,
  type Task,
  type TaskDraft,
  type ThreadMessage,
} from '@projecta/shared';
import { checkAccess, createLogger, mcpWorkDir, pasteDir } from '@projecta/shared/node';
import { AgentHost, IpcError, type AgentProcess } from './agent-host.js';
import { attachmentsDir, THREAD_ID_RE } from './attachments.js';
import { createHandlers } from './handlers.js';
import { runSelftest } from './selftest.js';
import { cleanOldFiles, DAY_MS, MCP_TMP_KEEP_DAYS } from './tmp-cleanup.js';
import { ConfigStore, UserError } from './store/config.js';
import { McpStore } from './store/mcp.js';
import { SecretStore } from './store/secrets.js';
import { TaskStore } from './store/tasks.js';
import { TaskScheduler } from './scheduler.js';
import { TaskRunner } from './task-runner.js';
import { ActivityControl } from './activity-control.js';
import { SkillStore } from './store/skills.js';
import { createForegroundReader } from './foreground.js';
import { createTray, skinTrayOk, trayIcon } from './tray.js';
import { loadSkins, skinsView, type SkinLoad } from './skins.js';
import { Ball } from './ball.js';
import { createDetector, onBallScreen } from './fullscreen.js';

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

// 只開一個 App（09 §9）：關掉視窗後 App 還在系統匣，再開一次就打開原本的視窗。
// 鎖是跟著資料夾的：--data-dir 的畫面測試不受影響；自動測試會自己再開一次 App，不加鎖
if (!SELFTEST && !app.requestSingleInstanceLock()) app.exit(0);
/** 開機自動啟動時只出現在系統匣，不打開主視窗（09 §9 決定 ③） */
const START_HIDDEN =
  process.argv.includes('--hidden') || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);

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
        // App 的資料夾（跟每次 chat.send 帶的 appDataDir 同一個；停止暫停中的回答時用）
        AGENT_APP_DIR: userData,
        // 本機 MCP 程式的工作資料夾（07 §7、技術驗證 27）
        AGENT_MCP_DIR: mcpWorkDir(userData),
        AGENT_PDF_CMAPS: pdfCmaps,
        // 關掉 Mastra 內建的使用統計（posthog，預設開著）：App 不收集任何資料（08 §1）。
        // 目前的 Mastra 只在我們沒用到的情況送，官方的開關先關著，升級後也不會開始送（2026-12-07）
        MASTRA_TELEMETRY_DISABLED: '1',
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
/** 正在進行和排隊中的回答（結束 App 前要確認，提案-懸浮球 §5） */
const activeRuns = new Set<string>();
/**
 * 進行中的回答：送出通知和到目前為止的事件（回答結束就清掉）。畫面載入或重新載入時用 chat.live 補上，
 * 才接得上正在進行的回答（2026-11-30 使用者回報：懸浮球重新建立後，小面板看不到主視窗正在跑的回答）
 */
const liveRuns = new Map<string, { sent?: ChatSent; events: ChatEvent[] }>();
/** 回答屬於哪個個人檔案（接回暫停的回答時用那個個人檔案的設定，09 §21） */
const runProfiles = new Map<string, string>();
/** 回答的事件：Agent 送來的，和 App 重開後補上的暫停中回答（restoreSuspended）走同一條 */
const onChatEvent = (e: ChatEvent) => {
  if (e.type === 'start') activeRuns.add(e.runId);
  // 暫停等確認不算進行中（存在資料庫裡，App 結束也接得回來，09 §21）；回覆後又算
  if (e.type === 'state' && e.state === 'awaitingApproval') activeRuns.delete(e.runId);
  if (e.type === 'userResponded') activeRuns.add(e.runId);
  if (e.type === 'finish') {
    activeRuns.delete(e.runId);
    liveRuns.delete(e.runId);
    runProfiles.delete(e.runId);
  } else {
    const r = liveRuns.get(e.runId) ?? { events: [] };
    r.events.push(e);
    liveRuns.set(e.runId, r);
  }
  broadcast(CHANNELS.chatEvent, e);
};
host.on('event', onChatEvent);
/**
 * Agent 運作時：暫停中、等使用者確認的回答（09 §21 決定 ④）。App 重開後 Main 手上沒有它們的事件，
 * 補上提問（用存好的那則提問）、開始、那一步、等待確認，畫面就看得到確認卡；Agent 重新啟動的話 Main 本來就有，不重複
 */
const restoreSuspended = async () => {
  const list = (await host.request('chat.suspended')) as SuspendedRun[];
  for (const s of list) {
    runProfiles.set(s.runId, s.resourceId);
    if (liveRuns.has(s.runId)) continue;
    const msgs = (await host
      .request('threads.get', { threadId: s.threadId, resourceId: s.resourceId })
      .catch(() => [])) as ThreadMessage[];
    const asked = msgs.filter((m) => m.role === 'user').at(-1);
    const sent: ChatSent = {
      runId: s.runId,
      threadId: s.threadId,
      text: asked?.text ?? '',
      ...(asked?.attachments?.length ? { attachments: asked.attachments } : {}),
      ...(asked ? { at: asked.createdAt } : {}),
    };
    liveRuns.set(s.runId, { sent, events: [] });
    broadcast(CHANNELS.chatSent, sent);
    let seq = 0;
    const ev = (body: ChatEventBody) =>
      onChatEvent({ runId: s.runId, threadId: s.threadId, seq: ++seq, ...body } as ChatEvent);
    ev({ type: 'start', provider: '', model: '' });
    ev({ type: 'state', state: 'usingTool' });
    ev({ type: 'toolCall', toolCallId: s.toolCallId, toolName: s.toolName, args: s.args });
    ev({ type: 'state', state: 'awaitingApproval' });
    ev({
      type: 'approvalRequired',
      toolCallId: s.toolCallId,
      toolName: s.toolName,
      args: s.args,
      reason: s.reason,
      level: s.level,
      ...(s.login ? { login: s.login } : {}),
      ...(s.input ? { input: s.input } : {}),
    });
  }
  if (list.length) log.info('暫停中、等確認的回答', { count: list.length });
};
/**
 * 「需要驗證身分」的卡（UI-14、技術驗證 40）：那個 MCP 伺服器在那個個人檔案登入好了，就接回等它的回答（跟按「允許」同一條路）。
 * 從卡片登入、從設定頁登入都算
 */
const resuming = new Set<string>();
const resumeLogin = (serverId: string, profileId: string) => {
  for (const [runId, r] of liveRuns) {
    const last = r.events.at(-1);
    if (last?.type !== 'approvalRequired' || last.login?.serverId !== serverId) continue;
    if ((last.login.profileId ?? runProfiles.get(runId)) !== profileId || resuming.has(last.toolCallId)) continue;
    const id = last.toolCallId;
    resuming.add(id);
    void Promise.resolve(handlers['chat.respondApproval']?.({ toolCallId: id, decision: 'allow' }))
      .catch((e: unknown) => log.warn('驗證身分後接不回回答', { name: (e as Error)?.name }))
      .finally(() => resuming.delete(id));
  }
};
host.on('status', (s) => {
  if (s === 'running')
    void restoreSuspended().catch((e: unknown) => log.error('找暫停中的回答時出錯', { name: (e as Error)?.name }));
});
host.on('status', (s) => {
  if (s !== 'running') activeRuns.clear();
});
host.on('status', (s) => broadcast(CHANNELS.agentStatus, s));

// ---- MCP（07 §7.3、03 §3.8）：Agent 啟動時、設定改變時，把所有個人檔案有啟用的伺服器送給 Agent ----
// OAuth 伺服器的狀態一個個人檔案一份（09 §13）：key 是「伺服器ID|個人檔案ID」，其他伺服器是伺服器 ID
const mcpStatuses = new Map<string, McpStatus>();
const statusKey = (s: { serverId: string; profileId?: string }) =>
  s.profileId ? `${s.serverId}|${s.profileId}` : s.serverId;
let configureMcp: () => Promise<void> = async () => {};
host.on('mcpStatus', (s: McpStatus) => {
  mcpStatuses.set(statusKey(s), s);
  broadcast(CHANNELS.mcpStatus, s);
  // 登入好了：接回等這個伺服器 × 個人檔案驗證身分的回答（UI-14、技術驗證 40）
  if (s.state === 'connected' && !s.loggingIn && s.profileId) resumeLogin(s.serverId, s.profileId);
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
/** 懸浮球和小面板的頁面（09 §10、§18：兩個視窗） */
const ballFile = path.join(import.meta.dirname, '../renderer/ball.html');
const panelFile = path.join(import.meta.dirname, '../renderer/panel.html');
function isOwnPage(e: IpcMainInvokeEvent): boolean {
  const url = e.senderFrame?.url ?? '';
  if (rendererUrl && url.startsWith(rendererUrl)) return true;
  try {
    const p = path.normalize(decodeURIComponent(new URL(url).pathname).replace(/^\/(\w:)/, '$1'));
    return (
      new URL(url).protocol === 'file:' && [rendererFile, ballFile, panelFile].some((f) => p === path.normalize(f))
    );
  } catch {
    return false;
  }
}
/** 懸浮球（app ready 後建立） */
let ball: Ball | null = null;
/** 換系統匣圖示（09 §22 造型）：系統匣建立後才有；設定的 handler 比系統匣早建立，所以經過這裡 */
let setTraySkin: (skin: BallSkin) => void = () => {};
/** 懸浮球的造型包（09 §22）：內建的（打包後在 resources/skins）＋自己做的（<userData>/skins） */
const BUILTIN_SKINS = app.isPackaged
  ? path.join(process.resourcesPath, 'skins')
  : path.resolve(import.meta.dirname, '../../skins');
const USER_SKINS = path.join(userData, 'skins');
let skinLoad: SkinLoad = { packs: [], skins: new Map(), problems: [] };
const reloadSkins = () => {
  skinLoad = loadSkins(BUILTIN_SKINS, USER_SKINS);
  for (const p of skinLoad.problems) log.warn('造型包讀不進來', p);
};
const skinDir = (skin: BallSkin) => skinLoad.skins.get(skin)?.dir; // 白球（'ball'）沒有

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
  // 懸浮球右鍵選單（03 §2.3）：打開主視窗並切到指定頁面
  'app.openMainWindow': (page) => {
    showMain();
    navigate(page === 'settings' ? { page: 'settings' } : { page: 'chat' });
  },
  // 懸浮球視窗專用（下面再檢查是不是球的視窗送來的）
  'ball.press': (down) => ball?.press(down === true),
  'ball.dragStart': () => ball?.dragStart(),
  'ball.dragEnd': () => ball?.dragEnd(),
  'ball.click': () => ball?.click(),
  'ball.getView': () => ball?.getView(),
  'ball.menu': () => ball?.menu(),
  'ball.dropFiles': (paths) =>
    ball?.dropFiles(Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : []),
  // 小面板的視窗專用（09 §18、§20）
  'panel.ready': (seq) => typeof seq === 'number' && ball?.panelReady(seq),
  'panel.closed': (seq) => typeof seq === 'number' && ball?.panelClosed(seq),
  'panel.requestClose': () => ball?.panelRequestClose(),
  'panel.setState': (s) => {
    const o = (s ?? {}) as { typing?: unknown; sent?: unknown };
    ball?.panelInput({
      ...(typeof o.typing === 'boolean' ? { typing: o.typing } : {}),
      ...(o.sent === true ? { sent: true } : {}),
    });
  },
};

// ---- 主視窗：按 ✕ 只是隱藏，App 留在系統匣繼續計時（07 §5.7） ----
let mainWin: BrowserWindow | null = null;
/** 結束前要做的事（暫停通知中還沒發的提醒改成錯過）；app ready 後才設定 */
let beforeQuit = () => {};
let quitting = false;
/** 要畫面換頁（還在載入就等載入完再送） */
let pendingNav: NavigateTo | null = null;
function navigate(to: NavigateTo): void {
  if (mainWin && !mainWin.isDestroyed() && !mainWin.webContents.isLoading())
    mainWin.webContents.send(CHANNELS.navigate, to);
  else pendingNav = to;
}
function showMain(): BrowserWindow {
  if (!mainWin || mainWin.isDestroyed()) mainWin = createWindow(true);
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
  return mainWin;
}
/** 結束（系統匣「結束」）：有正在回答的先確認 */
async function quitApp(): Promise<void> {
  if (activeRuns.size) {
    const r = await dialog.showMessageBox({
      type: 'question',
      buttons: ['結束', '取消'],
      defaultId: 1,
      cancelId: 1,
      message: `還有 ${activeRuns.size} 則回答正在進行，要結束嗎？`,
      detail: '結束後回答會停止，提醒也不會響，下次開啟時列為錯過的提醒。',
    });
    if (r.response !== 0) return;
  }
  quitting = true;
  app.quit();
}
app.on('second-instance', () => showMain());

// ---- 系統通知（07 §5.5、§5.6）：自動測試時記下來，不真的跳出 ----
export interface Note {
  title: string;
  body: string;
  click: () => void;
}
const selftestNotes: Note[] = [];
/** 留著通知物件，點了才收得到（Windows 通知中心裡的也算）；最多留 50 個 */
const liveNotes = new Set<Notification>();
function showNote(title: string, body: string, click: () => void): void {
  if (SELFTEST) {
    selftestNotes.push({ title, body, click });
    return;
  }
  const n = new Notification({ title, body });
  n.on('click', () => {
    liveNotes.delete(n);
    click();
  });
  liveNotes.add(n);
  if (liveNotes.size > 50) liveNotes.delete(liveNotes.values().next().value as Notification);
  n.show();
}

ipcMain.handle(CHANNELS.invoke, async (e, fn: string, args: unknown) => {
  if (!isOwnPage(e)) {
    log.warn('拒絕不是自己頁面送來的請求', { fn });
    return { ok: false, error: { code: 'notAllowed', message: '不允許的來源' } };
  }
  if (!(RENDERER_FUNCTIONS as readonly string[]).includes(fn))
    return { ok: false, error: { code: 'notAllowed', message: '不允許的功能' } };
  // ball.* 只有球的視窗能用、panel.* 只有小面板的視窗能用（主視窗不能移動球、改點穿）
  if (
    (fn.startsWith('ball.') && e.sender !== ball?.win?.webContents) ||
    (fn.startsWith('panel.') && e.sender !== ball?.panelWin?.webContents)
  )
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
function createWindow(show: boolean): BrowserWindow {
  const win = new BrowserWindow({
    width: 900,
    height: 680,
    title: PRODUCT.name,
    show,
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
  win.webContents.on('did-finish-load', () => {
    win.webContents.send(CHANNELS.agentStatus, host.status);
    if (pendingNav) win.webContents.send(CHANNELS.navigate, pendingNav);
    pendingNav = null;
  });
  // 主視窗打開 → 球偷看；關掉 / 縮到工作列 → 球跳回原位（提案-懸浮球 §1）
  const mainOpen = () => ball?.setMainOpen(!win.isDestroyed() && win.isVisible() && !win.isMinimized());
  for (const ev of ['show', 'hide', 'minimize', 'restore'] as const) win.on(ev as 'show', mainOpen);
  // 頁面當掉（記憶體不夠、GPU 出錯等）：重新載入，不然主視窗一直空白到重開 App（2026-12-08 補上，懸浮球和小面板早就有）。
  // 視窗本身還在，重新載入就好；回答在 Agent 裡照跑，頁面載入後跟平常打開一樣重新讀狀態
  win.webContents.on('render-process-gone', (_e, details) => {
    if (quitting || details.reason === 'clean-exit') return;
    log.warn('主視窗的頁面當掉了，重新載入', { reason: details.reason });
    if (!win.isDestroyed()) win.webContents.reload();
  });
  // Windows 關機、重新開機、登出：系統直接結束 App，不會送 before-quit（Electron 的 session-end 是給視窗的事件），
  // 在這裡做結束前要做的事，不然暫停中還沒發的提醒會漏掉（2026-12-08 補上）。主視窗一開 App 就建立、按 ✕ 只是隱藏，一定收得到
  win.on('session-end', () => {
    quitting = true;
    log.info('Windows 關機或登出，App 結束');
    beforeQuit();
    host.stop();
  });
  // 按 ✕：隱藏，不結束（系統匣「結束」才真的結束）
  win.on('close', (ev) => {
    if (quitting) return;
    ev.preventDefault();
    win.hide();
  });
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
  const loaded = await secrets.load();
  const cfg = new ConfigStore(userData, secrets);
  reloadSkins();
  const clearedNames = cfg.markClearedSecrets(loaded.cleared);
  if (clearedNames.length) log.warn('API Key 解不開，已清除，需要重新輸入', { providers: clearedNames });
  if (loaded.unavailable) log.warn('目前無法使用系統的加密功能，機密暫時讀不到');
  // 外觀（10 §4.7）：Electron 的 nativeTheme 讓所有視窗的「淺色 / 深色」跟著換
  nativeTheme.themeSource = cfg.getSettings().appearance;
  const mcp = new McpStore(userData, secrets);
  configureMcp = async () => {
    if (host.status !== 'running') return; // Agent 啟動後會再送一次
    const ids = [...cfg.mcpEnabledAnywhere()].filter((id) => mcp.has(id));
    for (const k of mcpStatuses.keys()) if (!ids.includes(k.split('|')[0]!)) mcpStatuses.delete(k);
    await host.request('mcp.configure', { servers: mcp.configs(ids, (id) => cfg.mcpProfilesFor(id)) });
  };
  if (host.status === 'running') void configureMcp().catch(() => {});

  // ---- 任務（07 §5）：保存、計時、通知 ----
  const tasks = new TaskStore(userData);
  const tasksChanged = () => {
    broadcast(CHANNELS.tasksChanged, null);
    broadcast(CHANNELS.profilesChanged, null); // 選單的紅點
  };
  /** 點提醒的通知：打開主視窗 → 切到那個個人檔案 → 打開建立提醒的對話（對話刪掉了就不換） */
  let lastAlert: Task | null = null;
  /** 切到提醒的個人檔案和對話（點通知、點正在跳的球都用） */
  const switchToTask = async (t: Task) => {
    if (t.profileId !== cfg.currentProfileId && cfg.listProfiles().some((p) => p.id === t.profileId))
      await handlers['profiles.setCurrent']?.(t.profileId);
    if (!t.threadId) return;
    const list = (await host.request('threads.list', { resourceId: t.profileId }).catch(() => [])) as { id: string }[];
    if (list.some((x) => x.id === t.threadId)) await handlers['threads.setCurrent']?.(t.threadId);
  };
  const openTask = async (t: Task) => {
    showMain();
    navigate({ page: 'chat' });
    await switchToTask(t);
  };
  const scheduler = new TaskScheduler(tasks, {
    notify: (due) => {
      const names = new Map(cfg.listProfiles().map((p) => [p.id, p.name]));
      for (const t of due) {
        // 不是目前個人檔案的：加上名稱「提醒（私人）」
        const other = t.profileId !== cfg.currentProfileId ? names.get(t.profileId) : undefined;
        showNote(other ? `提醒（${other}）` : '提醒', taskName(t), () => void openTask(t));
      }
      // 懸浮球一直跳，直到點球或 1 分鐘（提案-懸浮球 §4）；點球打開最後到點的那個
      lastAlert = due.at(-1) ?? null;
      ball?.alert();
      log.info('提醒到點', { count: due.length });
    },
    // 讓助理做事到點（或補做）：交給任務執行，一次一個（09 §19 決定 ②）
    run: (t, o) => runner.enqueue(t, o.makeup),
    onChanged: tasksChanged,
  });
  const onTasksChanged = () => {
    scheduler.reschedule();
    tasksChanged();
  };
  // 電腦醒來：睡眠中到點的照常通知（09 §9 決定 ②）
  powerMonitor.on('resume', () => scheduler.reschedule());
  // 任務執行（09 §19）：用任務所屬個人檔案的設定開新對話；點通知打開那個對話
  const runner = new TaskRunner({
    store: tasks,
    start: (o) => handlers['tasks.startRun']!(o) as Promise<{ runId: string; threadId: string }>,
    stop: (runId) => host.request('chat.stop', { runId }),
    notify: (title, body, open) => {
      const other =
        open.profileId !== cfg.currentProfileId
          ? cfg.listProfiles().find((p) => p.id === open.profileId)?.name
          : undefined;
      showNote(
        other ? `${title}（${other}）` : title,
        body,
        () => void openTask({ profileId: open.profileId, threadId: open.threadId ?? null } as Task),
      );
    },
    onChanged: tasksChanged,
    suspended: () => host.request('chat.suspended') as Promise<SuspendedRun[]>,
    log,
    ready: () => host.status === 'running',
  });
  host.on('event', (e: ChatEvent) => runner.onEvent(e));
  // Agent 第一次運作時對過上次還在執行的任務：還在等確認的接回，其他的記失敗並通知（09 §21）
  host.on('status', (s) => (s === 'running' ? void runner.agentUp() : runner.agentDown()));

  // Skill（第二版，09 §17）：userData/skills/<內部名稱>/SKILL.md
  const skills = new SkillStore(path.join(userData, 'skills'));

  // 電腦使用習慣（09 §16）：預設關閉；打開的話收集前景視窗、每天整理寫進記憶（只有 Windows）
  const activity = new ActivityControl({
    cfg,
    log,
    userData,
    read: createForegroundReader(),
    idleSec: () => powerMonitor.getSystemIdleTime(),
    // 助理自己的視窗不記
    ownPids: () => new Set(app.getAppMetrics().map((m) => m.pid)),
    summarize: async (llm, kind, input) => (await host.request('activity.summarize', { llm, kind, input })) as string,
    writeMemory: async (resourceId, habits, recent) => {
      await host.request('activity.writeMemory', { resourceId, habits, recent });
    },
    onChange: () => broadcast(CHANNELS.activityChanged, null),
  });
  // Agent 運作後才開始（整理要呼叫 Agent）；睡眠醒來看看要不要補整理
  let activityStarted = false;
  host.on('status', (st) => {
    if (st === 'running' && !activityStarted) {
      activityStarted = true;
      activity.start();
    }
  });
  powerMonitor.on('resume', () => activity.resume());
  // 只做一次：Windows 關機時 session-end 先做了，之後如果還有 before-quit 不再做
  beforeQuit = () => {
    beforeQuit = () => {};
    scheduler.holdToMissed();
    runner.shutdown();
    activity.stop();
  };

  handlers = createHandlers({
    host,
    cfg,
    runTask: (t) => runner.enqueue(t),
    trackTaskCard: (t, runId, threadId) => runner.trackCard(t, runId, threadId),
    mcp,
    mcpStatus: (id, profileId) =>
      (profileId ? mcpStatuses.get(`${id}|${profileId}`) : undefined) ?? mcpStatuses.get(id),
    configureMcp: () => configureMcp(),
    log,
    userData,
    onCurrentThreadChanged: (id) => broadcast(CHANNELS.currentThread, id),
    onProfilesChanged: () => broadcast(CHANNELS.profilesChanged, null),
    applyAppearance: (a) => {
      nativeTheme.themeSource = a;
      broadcast(CHANNELS.appearance, a);
    },
    applyBallSkin: (skin) => {
      setTraySkin(skin);
      broadcast(CHANNELS.ballSkin, skinsView(skinLoad, cfg.ballSkin(), cfg.getSettings(), USER_SKINS));
    },
    skins: () => skinLoad,
    skinsFolder: USER_SKINS,
    reloadSkins,
    pickFolder: async () => {
      // 父視窗固定用主視窗（選檔是從設定頁開的；不能拿到懸浮球或小面板的視窗）
      const parent = mainWin && !mainWin.isDestroyed() ? mainWin : null;
      const opts = { title: '選擇要授權的資料夾', properties: ['openDirectory' as const] };
      const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    pickSkillFile: async () => {
      // 父視窗固定用主視窗（選檔是從設定頁開的；不能拿到懸浮球或小面板的視窗）
      const parent = mainWin && !mainWin.isDestroyed() ? mainWin : null;
      const opts = {
        title: '選擇要匯入的 SKILL.md',
        properties: ['openFile' as const],
        filters: [{ name: 'SKILL.md', extensions: ['md'] }],
      };
      const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    allowFolderArg: DEV || SELFTEST,
    openPath: (p) => shell.openPath(p),
    showInFolder: (p) => shell.showItemInFolder(p),
    // Electron 45 的剪貼簿是非同步、照 W3C 的 read()：找 PNG 那一項
    readClipboardImage: async () => {
      for (const item of await clipboard.read()) {
        if (!item.types.includes('image/png')) continue;
        const blob = (await item.getType('image/png')) as Blob;
        return Buffer.from(await blob.arrayBuffer());
      }
      return null;
    },
    openExternal: (url) => shell.openExternal(url),
    activity,
    skills,
    onChatSent: (s, profileId) => {
      const r = liveRuns.get(s.runId) ?? { events: [] };
      liveRuns.set(s.runId, { ...r, sent: s });
      runProfiles.set(s.runId, profileId);
      broadcast(CHANNELS.chatSent, s);
    },
    parkedRun: (toolCallId) => {
      for (const [runId, r] of liveRuns) {
        const last = r.events.at(-1);
        if (last?.type !== 'approvalRequired' || last.toolCallId !== toolCallId) continue;
        const profileId = runProfiles.get(runId);
        return profileId
          ? { runId, threadId: last.threadId, profileId, seq: last.seq, ...(last.login ? { login: last.login } : {}) }
          : null;
      }
      return null;
    },
    resumeLogin: (serverId, profileId) => resumeLogin(serverId, profileId),
    liveRuns: () => [...liveRuns.values()],
    tasks,
    onTasksChanged,
    applyLaunchAtLogin: (on) => {
      // dev 模式不寫進系統的開機項目（不然會把開發用的 Electron 設成開機執行），只存設定（09 §9）
      if (!app.isPackaged) return log.info('開發模式：開機自動啟動只存設定');
      app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
    },
  });
  protocol.handle(ATTACHMENT_SCHEME, (req) => {
    const u = new URL(req.url);
    const threadId = u.hostname;
    const file = decodeURIComponent(u.pathname.slice(1));
    if (!THREAD_ID_RE.test(threadId) || !file || file !== path.basename(file)) return new Response('', { status: 404 });
    return net.fetch(pathToFileURL(path.join(attachmentsDir(userData, threadId), file)).toString());
  });
  // Agent 要 Main 代做的事（白名單見 AGENT_TO_MAIN_ALLOWED）：提醒和任務（tasks.*）、存 Skill、MCP 的登入資料和打開登入網址、
  // 移到資源回收筒（再檢查一次：送出訊息那個個人檔案的白名單）。都只動送出訊息那個個人檔案的
  agentRequests = async (fn, args) => {
    // 提醒的工具（07 §5.3、§5.4）：只能動送出訊息那個個人檔案的
    if (fn.startsWith('tasks.')) {
      const ta = args as { resourceId?: string; threadId?: string; at?: unknown; text?: unknown; id?: string };
      const rid = String(ta?.resourceId ?? '');
      if (!cfg.listProfiles().some((p) => p.id === rid)) throw new Error('找不到這個個人檔案');
      if (fn === 'tasks.create') {
        const t = tasks.create({ profileId: rid, threadId: ta.threadId ?? null, at: ta.at, text: ta.text });
        onTasksChanged();
        log.info('建立提醒');
        return { id: t.id, time: fmtTaskTime(t.trigger.at), text: t.action.text };
      }
      // 對話中建立提醒只建單次提醒（重複的、讓助理做事的用 createTask，09 §19 決定 ①）
      // 查看：等待中的單次提醒和任務（重複的、手動的、讓助理做事的；2026-12-01 使用者問「有哪些任務」時只看得到提醒）
      if (fn === 'tasks.list')
        return tasks
          .listFor(rid)
          .filter((t) => t.status === 'pending')
          .map((t) =>
            isReminder(t)
              ? { id: t.id, type: '提醒', time: fmtTaskTime(t.trigger.at), text: t.action.text }
              : {
                  id: t.id,
                  type: '任務',
                  time: fmtTrigger(t.trigger) + (t.paused ? '（已暫停）' : ''),
                  text: taskName(t),
                  what: t.action.kind === 'remind' ? '只提醒' : '讓助理做事',
                },
          );
      // 「建立任務」卡片按了「建立」（09 §21 決定 ③）：工具用改好的內容存，屬於那次回答的個人檔案和對話（預先允許在 TaskStore 檢查）
      if (fn === 'tasks.save') {
        const draft = (args as { draft?: TaskDraft })?.draft;
        if (!draft || typeof draft !== 'object') throw new Error('任務的內容不正確');
        const t = tasks.save(rid, ta.threadId ?? null, draft);
        onTasksChanged();
        log.info('新增任務');
        return t.id;
      }
      if (fn === 'tasks.cancel') {
        const id = String(ta?.id ?? '');
        const r = tasks.get(id);
        if (r && !isReminder(r)) throw new Error('這是任務不是提醒，請使用者到設定頁「任務」刪除或暫停');
        const t = tasks.cancel(id, rid) as Reminder;
        onTasksChanged();
        log.info('取消提醒');
        return { cancelled: t.id, time: fmtTaskTime(t.trigger.at), text: t.action.text };
      }
    }
    // 「新增 Skill」卡片按了「儲存」（09 §21 決定 ③）：工具用改好的內容存，在那次回答的個人檔案啟用（09 §17 決定 ④）
    if (fn === 'skills.save') {
      const a = args as { draft?: SkillDraft; resourceId?: string };
      const rid = String(a?.resourceId ?? '');
      if (!cfg.listProfiles().some((p) => p.id === rid)) throw new Error('找不到這個個人檔案');
      if (!a.draft || typeof a.draft !== 'object') throw new Error('Skill 的內容不正確');
      // 欄位、參考檔沒給時由 SkillStore 補成空的（跟設定頁同一個 save）
      const id = skills.save(a.draft);
      cfg.setSkillEnabled(id, true, rid);
      // 設定頁開著的話要重新讀 Skill 清單（設定頁自己存的不用：它自己會重新讀）
      broadcast(CHANNELS.profilesChanged, null);
      log.info('新增 Skill'); // 不記名稱和內容
      return id;
    }
    // MCP 的 OAuth（09 §13）：Agent 交來登入資料（Mastra 換到、更新 Token 時），Main 加密保存；不記內容
    if (fn === 'mcp.saveAuth') {
      const a = args as { serverId?: string; profileId?: string; data?: unknown };
      const sid = String(a?.serverId ?? '');
      const pid = String(a?.profileId ?? '');
      if (!mcp.isOAuth(sid) || !cfg.listProfiles().some((p) => p.id === pid))
        throw new Error('找不到這個伺服器或個人檔案');
      const data = Object.fromEntries(
        Object.entries((a.data ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
      );
      await mcp.saveAuth(sid, pid, data);
      return null;
    }
    // 用系統瀏覽器打開登入網址：只接受 https（本機 127.0.0.1、localhost 可以 http）；自動測試不開真的瀏覽器，用程式代替
    if (fn === 'mcp.openAuthUrl') {
      const u = new URL(String((args as { url?: unknown })?.url ?? ''));
      const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
      if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local))) throw new Error('登入網址不正確');
      if (SELFTEST) {
        const r = await fetch(u, { redirect: 'manual' });
        const loc = r.headers.get('location');
        if (loc) await fetch(loc);
      } else await shell.openExternal(u.href);
      log.info('打開 MCP 登入網址'); // 不記網址
      return null;
    }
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

  // tmp/mcp：刪掉超過 7 天的暫存（Agent 和 MCP 程式啟動前；不等它，不擋開 App）
  void cleanOldFiles(mcpWorkDir(userData), MCP_TMP_KEEP_DAYS * DAY_MS)
    .then((count) => count && log.info('清掉 tmp/mcp 的舊檔案', { count }))
    .catch(() => {});
  // tmp/paste（貼上的圖片，送出時已經複製進對話的附件資料夾）：一樣保留 7 天
  void cleanOldFiles(pasteDir(userData), MCP_TMP_KEEP_DAYS * DAY_MS)
    .then((count) => count && log.info('清掉 tmp/paste 的舊檔案', { count }))
    .catch(() => {});
  host.start();
  const win = createWindow(!SELFTEST && !START_HIDDEN);
  mainWin = win;

  // 系統匣（09 §9 決定 ①④）；圖示打包後在 resources/tray
  const iconDir = app.isPackaged
    ? path.join(process.resourcesPath, 'tray')
    : path.resolve(import.meta.dirname, '../../resources');
  // 懸浮球（09 §10）：主視窗開著時去邊緣偷看
  ball = new Ball({
    cfg,
    log,
    preload: path.join(import.meta.dirname, '../preload/index.cjs'),
    load: (w, page) => {
      if (rendererUrl) void w.loadURL(rendererUrl.replace(/\/?$/, `/${page}.html`));
      else void w.loadFile(page === 'ball' ? ballFile : panelFile);
    },
    // 點正在跳的球：切到那個提醒的對話（小面板由 ball-state 展開）
    onAlertClicked: () => {
      if (lastAlert) void switchToTask(lastAlert);
    },
    onLoaded: (w) => w.webContents.send(CHANNELS.agentStatus, host.status),
    openMain: (page) => {
      showMain();
      navigate({ page });
    },
    newChat: () => handlers['threads.setCurrent']?.(null),
  });
  ball.create();
  ball.setMainOpen(win.isVisible());
  // 其他 App 全螢幕時自動隱藏（09 §10 6c；只有 Windows）：每 0.5 秒看最前面的視窗是不是蓋滿球所在的螢幕；小面板開著時不藏（狀態機決定，ball-state.ts）
  let fsDetectOk = false;
  /** 最後一次偵測的結果（自動測試看得到） */
  let fsLast: unknown = null;
  /** 自動測試時暫停偵測（不然手動叫球藏起來，下一次偵測又叫回來） */
  let fsPaused = false;
  await createDetector().then(
    (detect) => {
      if (!detect) return;
      fsDetectOk = true;
      log.info('全螢幕偵測已啟動');
      setInterval(() => {
        if (!ball || fsPaused) return;
        try {
          const st = detect();
          const hide = onBallScreen(st, ball.center);
          fsLast = { ...st, hide, center: ball.center };
          ball.setFsHidden(hide);
        } catch (e) {
          log.warn('全螢幕偵測出錯', { name: (e as Error)?.name });
        }
      }, 500);
    },
    (e: unknown) =>
      log.warn('全螢幕偵測載入失敗，懸浮球不會自動隱藏', {
        name: (e as Error)?.name,
        message: String((e as Error)?.message ?? e).slice(0, 300),
      }),
  );

  const tray = createTray({
    icon: () => trayIcon(iconDir, skinDir(cfg.ballSkin())),
    ballHidden: () => ball?.hidden ?? false,
    setBallHidden: (h) => ball?.setHidden(h),
    openMain: () => void showMain(),
    openSettings: () => {
      showMain();
      navigate({ page: 'settings' });
    },
    paused: () => scheduler.paused,
    pauseLeftMinutes: () => scheduler.pauseLeftMinutes(),
    pause: () => scheduler.pause(),
    resume: () => scheduler.resume(),
    quit: () => void quitApp(),
  });
  setTraySkin = (skin) => tray.setImage(trayIcon(iconDir, skinDir(skin)));

  // 啟動時錯過的（App 沒開時到點）：只發一則；點了打開任務頁（有錯過的個人檔案，07 §5「任務和個人檔案」）
  const missed = scheduler.start();
  if (missed.length)
    showNote('提醒', `你有 ${missed.length} 個錯過的提醒`, () => {
      showMain();
      const withMissed = tasks.profilesWithMissed();
      const target = withMissed.has(cfg.currentProfileId)
        ? null
        : cfg.listProfiles().find((p) => withMissed.has(p.id))?.id;
      if (target) void handlers['profiles.setCurrent']?.(target);
      navigate({ page: 'settings', cat: 'tasks' });
    });

  if (SELFTEST) {
    const ok = await runSelftest({
      host,
      win,
      logsDir,
      userData,
      debug: (fn) => host.request(fn),
      notes: selftestNotes,
      scheduler,
      tasks,
      tray,
      ball,
      fsDetectOk,
      fsLast: () => fsLast,
      fsPause: (on: boolean) => (fsPaused = on),
      trayIconOk: !trayIcon(iconDir).isEmpty(),
      traySkinsOk:
        skinLoad.skins.size > 0 &&
        [...skinLoad.skins.values()].filter((sk) => sk.builtin).every((sk) => skinTrayOk(sk.dir)),
    });
    host.stop();
    app.exit(ok ? 0 : 1);
  }
});

app.on('before-quit', () => {
  quitting = true;
  beforeQuit();
  log.info('App 結束');
  host.stop();
});
// 視窗都關了也不結束：App 留在系統匣（07 §5.7）
app.on('window-all-closed', () => {});
// macOS：點 Dock 圖示打開主視窗
app.on('activate', () => showMain());
