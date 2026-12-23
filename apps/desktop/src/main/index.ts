// Main：管理視窗、轉送畫面和 Agent 之間的訊息、啟動和監控 Agent（docs/02 §2.1、03）
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  clipboard,
  ClipboardItem,
  dialog,
  net,
  protocol,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  shell,
  utilityProcess,
  type IpcMainInvokeEvent,
} from 'electron';
import {
  ATTACHMENT_SCHEME,
  CHANNELS,
  DAY_MS,
  errText,
  PRODUCT,
  RENDERER_FUNCTIONS,
  SETTINGS_CATS,
  type AgentToMainFn,
  type AppInfo,
  type BallSkin,
  type ChatEvent,
  type ChatEventBody,
  type ChatSent,
  type LiveRunEvents,
  type McpStatus,
  type McpTool,
  type MainWindowPlace,
  type NavigateTo,
  type SettingsCat,
  type SuspendedRun,
  type SuspendedRunsArgs,
  type ThreadMessage,
  UserError,
} from '@projecta/shared';
import { attachmentsDir, createLogger, mcpWorkDir, pasteDir, THREAD_ID_RE } from '@projecta/shared/node';
import { AgentHost, IpcError, type AgentProcess } from './agent-host.js';
import { QueuedCopies, withAttachmentPaths } from './attachments.js';
import { createAgentRequests } from './agent-requests.js';
import { createHandlers, placesFor } from './handlers.js';
import { runSelftest } from './selftest/index.js';
import { cleanOldFiles, MCP_TMP_KEEP_DAYS } from './tmp-cleanup.js';
import { ConfigStore } from './store/config.js';
import { onSaveFailed, takeBrokenFiles } from './store/json-file.js';
import { McpStore } from './store/mcp.js';
import { SecretStore } from './store/secrets.js';
import { TaskStore } from './store/tasks.js';
import { TaskScheduler } from './scheduler.js';
import { Notifier, type Note, type NoteOpen } from './notes.js';
import { TaskRunner } from './task-runner.js';
import { SkillStore } from './store/skills.js';
import { createTray, skinTrayOk, trayIcon } from './tray.js';
import type { Tray } from 'electron';
import { loadSkins, skinsView, withCssProblems, type SkinLoad } from './skins.js';
import { Ball } from './ball.js';
import { mainPlace } from './window-place.js';
import { createDetector, onBallScreen } from './fullscreen.js';
import { shrinkImage } from './image-shrink.js';
import { lockDownWebContents, secureWebPreferences } from './window-security.js';

// --selftest：自動測試；跑完會自己用 --selftest-restart 再開一次，檢查重開後還在
const SELFTEST = process.argv.includes('--selftest') || process.argv.includes('--selftest-restart');
const DEV = !app.isPackaged;
/** 跟著 App 一起帶的檔案：打包後在 resources/<packaged>，開發時在原始碼的位置 */
const resourceDir = (packaged: string, dev: string): string =>
  DEV ? path.resolve(import.meta.dirname, dev) : path.join(process.resourcesPath, packaged);

// ---- 產品名稱設定：名稱、App ID、資料夾名稱都從 product.json 讀（09 §5） ----
app.setName(PRODUCT.name);
// 資料夾名稱自己指定：之後改顯示名稱，資料也不會搬家
// 開發時可以用 --data-dir=<資料夾> 指定別的資料夾（畫面測試用，不碰使用者真正的資料）；打包後不接受
const devDataDir = DEV ? process.argv.find((a) => a.startsWith('--data-dir='))?.slice('--data-dir='.length) : undefined;
app.setPath(
  'userData',
  devDataDir || path.join(app.getPath('appData'), PRODUCT.dataDir + (SELFTEST ? '-selftest' : '')),
);
if (process.platform === 'win32') app.setAppUserModelId(PRODUCT.appId);

// 只開一個 App（09 §9）：關掉視窗後 App 還在系統匣，再開一次就打開原本的視窗。
// 鎖是跟著資料夾的：--data-dir 的畫面測試不受影響；自動測試會自己再開一次 App，不加鎖
if (!SELFTEST && !app.requestSingleInstanceLock()) app.exit(0);
// 所有視窗不跳網址、不開新視窗（08 §1）：要在建任何視窗之前
lockDownWebContents();
/** 開機自動啟動時只出現在系統匣，不打開主視窗（09 §9 決定 ③）：寫進系統的開機項目帶這個參數 */
const HIDDEN_ARG = '--hidden';
const LOGIN_ARGS = [HIDDEN_ARG];
const START_HIDDEN =
  process.argv.includes(HIDDEN_ARG) || (process.platform === 'darwin' && app.getLoginItemSettings().wasOpenedAtLogin);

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
const pdfCmaps = resourceDir('pdf-cmaps', '../../../../node_modules/pdfjs-dist/cmaps');
/** Agent 向 Main 發的請求（03 §3.7）；app ready 後才設定 */
let agentRequests: (fn: AgentToMainFn, args: unknown) => Promise<unknown> = async () => {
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
        // 測試用工具：自動測試時有；開發時可以用環境變數 AMETH_TEST_TOOLS=1 打開（畫面測試步數上限用）
        AGENT_TEST_TOOLS: SELFTEST || (DEV && process.env.AMETH_TEST_TOOLS === '1') ? '1' : '0',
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
const liveRuns = new Map<string, LiveRunEvents>();
/** 排隊中的訊息這次新複製的附件：排隊中就取消時刪掉，開始回答就留著（全面檢查 08E-29） */
const queuedCopies = new QueuedCopies(userData);
type WaitingCard = Extract<ChatEvent, { type: 'approvalRequired' }>;
/** 這個回答正在等的確認卡（最後一個事件是 approvalRequired）；沒在等是 undefined */
const waitingCard = (runId: string): WaitingCard | undefined => {
  const last = liveRuns.get(runId)?.events.at(-1);
  return last?.type === 'approvalRequired' ? last : undefined;
};
/** 回答屬於哪個個人檔案（接回暫停的回答時用那個個人檔案的設定，09 §21） */
const runProfiles = new Map<string, string>();
/**
 * 「需要登入」的卡（UI-14、技術驗證 40）：那個 MCP 伺服器登入好了，接回等它的那一步（跟按「允許」同一條路）。
 * 同一步只接一次：登入完成的通知和卡片（chat.verifyLogin）都會來，拿到同一個結果，接不回時卡片才知道原因（UI-31）。
 * 接不回就忘掉（可以再接）；接回了記到那一步的「使用者已回覆」事件來為止（中間再來的不會多接一次）
 */
const resuming = new Map<string, Promise<void>>();
const resumeLogin = (toolCallId: string): Promise<void> => {
  const going = resuming.get(toolCallId);
  if (going) return going;
  const p = Promise.resolve(handlers['chat.respondApproval']?.({ toolCallId, decision: 'allow' })).then(() => {});
  resuming.set(toolCallId, p);
  p.catch(() => resuming.delete(toolCallId));
  return p;
};
/** 回答的事件：Agent 送來的，和 App 重開後補上的暫停中回答（restoreSuspended）走同一條 */
const onChatEvent = (e: ChatEvent) => {
  if (e.type === 'start') activeRuns.add(e.runId);
  // 暫停等確認不算進行中（存在資料庫裡，App 結束也接得回來，09 §21）；回覆後又算
  if (e.type === 'state' && e.state === 'awaitingApproval') activeRuns.delete(e.runId);
  if (e.type === 'state' && e.state === 'thinking') queuedCopies.keep(e.runId);
  if (e.type === 'userResponded') {
    activeRuns.add(e.runId);
    resuming.delete(e.toolCallId);
  }
  if (e.type === 'finish') {
    activeRuns.delete(e.runId);
    liveRuns.delete(e.runId);
    runProfiles.delete(e.runId);
  } else {
    const r = liveRuns.get(e.runId) ?? { events: [] };
    r.events.push({ ...e, at: Date.now() });
    liveRuns.set(e.runId, r);
  }
  broadcast(CHANNELS.chatEvent, e);
};
host.on('event', onChatEvent);
/**
 * Agent 運作時：暫停中、等使用者確認的回答（09 §21 決定 ④）。App 重開後 Main 手上沒有它們的事件，
 * 補上提問（用存好的那則提問，連同 Skill、任務卡）、暫停前存好的內容和秒數（Mastra 每一步都存）、開始、那一步、等待確認，
 * 畫面就跟沒重開時一樣；Agent 重新啟動的話 Main 本來就有，不重複
 */
const restoreSuspended = async () => {
  const list = await suspendedRuns();
  for (const s of list) {
    runProfiles.set(s.runId, s.resourceId);
    if (liveRuns.has(s.runId)) continue;
    // 附件補上完整路徑：跟開對話同一個（提問的附件點得開，全面檢查 08B-30）
    const msgs = withAttachmentPaths(
      (await host
        .request('threads.get', { threadId: s.threadId, resourceId: s.resourceId })
        .catch(() => [])) as ThreadMessage[],
      userData,
      s.threadId,
    );
    // 同一個對話一次只跑一個回答：最後一則提問之後的回答都是這個回答暫停前存好的；在等確認的那一步下面另外補
    const at = msgs.map((m) => m.role).lastIndexOf('user');
    const asked = msgs[at];
    const parts = msgs
      .slice(at + 1)
      .flatMap((m) => (m.role === 'assistant' && !m.unsaved ? (m.parts ?? []) : []))
      .filter((p) => !(p.type === 'tool' && p.toolCallId === s.toolCallId));
    const sent: ChatSent = {
      runId: s.runId,
      threadId: s.threadId,
      text: asked?.text ?? '',
      ...(asked?.attachments?.length ? { attachments: asked.attachments } : {}),
      ...(asked?.asked?.skill ? { skill: asked.asked.skill } : {}),
      ...(asked?.asked?.taskCard ? { taskCard: asked.asked.taskCard } : {}),
      ...(asked ? { at: asked.createdAt } : {}),
      ...(parts.length ? { stored: { parts, ...(s.timing ? { timing: s.timing } : {}) } } : {}),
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
    const { runId: _r, threadId: _t, resourceId: _p, suspendedAt: _a, timing: _m, ...card } = s;
    ev({ type: 'approvalRequired', ...card });
  }
  if (list.length) log.info('暫停中、等確認的回答', { count: list.length });
};
/** 那個 MCP 伺服器在那個個人檔案登入好了（從卡片登入、從設定頁登入都算）：接回等它的回答 */
const resumeLoggedIn = (serverId: string, profileId: string) => {
  for (const runId of liveRuns.keys()) {
    const last = waitingCard(runId);
    if (last?.login?.serverId !== serverId) continue;
    if ((last.login.profileId ?? runProfiles.get(runId)) !== profileId) continue;
    void resumeLogin(last.toolCallId).catch((e: unknown) => log.warn('登入後接不回回答', { name: (e as Error)?.name }));
  }
};
host.on('status', (s) => {
  if (s !== 'running') activeRuns.clear();
});
host.on('status', (s) => broadcast(CHANNELS.agentStatus, s));

// ---- MCP（07 §7.3、03 §3.8）：Agent 啟動時、設定改變時，把所有個人檔案有啟用的伺服器送給 Agent ----
// 每個伺服器在每個啟用它的個人檔案各一條連線（UI-36）：狀態的 key 是「伺服器ID|個人檔案ID」
const mcpStatuses = new Map<string, McpStatus>();
/** 圖片「另存新檔…」上次存到的資料夾（這次開 App 期間記著，全面檢查 08E-15） */
let lastSaveDir: string | undefined;
const statusKey = (s: { serverId: string; profileId: string }) => `${s.serverId}|${s.profileId}`;
/** 這台伺服器在這個個人檔案的連線狀態（還沒連過是 undefined） */
const mcpStatus = (serverId: string, profileId: string) => mcpStatuses.get(statusKey({ serverId, profileId }));
let configureMcp: () => Promise<void> = async () => {};
/** 連上了：把讀到的工具存起來（沒連上也看得到、設得到權限，UI-36 ①）；設定讀好之後才有 */
let rememberTools: (s: McpStatus) => Promise<void> = async () => {};
/** 暫停中、等使用者確認的回答（Agent 的 chat.suspended）；設定讀好之後才有 */
let suspendedRuns: () => Promise<SuspendedRun[]> = async () => [];
host.on('mcpStatus', (s: McpStatus) => {
  mcpStatuses.set(statusKey(s), s);
  // 已連線：先存好工具再通知畫面（畫面收到後讀的工具清單就是新的）
  void (s.state === 'connected' ? rememberTools(s) : Promise.resolve())
    .catch((e: unknown) => log.warn('MCP 工具清單存不進去', { name: (e as Error)?.name }))
    .finally(() => broadcast(CHANNELS.mcpStatus, s));
  // 登入好了：接回等這個伺服器 × 個人檔案登入的回答（UI-14、技術驗證 40）
  if (s.state === 'connected' && !s.loggingIn) resumeLoggedIn(s.serverId, s.profileId);
  if (s.state === 'error') log.warn('MCP 伺服器連線失敗'); // 不記名稱和原因（可能含路徑）
});
/** Main 準備好了：MCP 設定讀得到、Agent 的請求（查提醒…）能處理（app ready 後設定） */
let mainReady = false;
/**
 * Agent 開始運作、Main 也準備好了：先送 MCP 設定，再找回暫停中的回答。
 * 順序不能反：執行前確認的卡（等級、標題）是 Agent 從 MCP 設定、向 Main 查提醒算出來的（09 §21），
 * 還沒有設定時算出來的卡沒有標題
 */
const syncAgent = () => {
  if (!mainReady || host.status !== 'running') return;
  void configureMcp()
    .catch((e: unknown) => log.error('MCP 設定送不出去', { name: (e as Error)?.name }))
    .then(() => restoreSuspended())
    .catch((e: unknown) => log.error('找暫停中的回答時出錯', { name: (e as Error)?.name }));
};
host.on('status', (s) => {
  if (s === 'running') syncAgent();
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
  try {
    // 開發時：同一個來源（協定、主機、埠都一樣）；不用字首比對，localhost:51730、localhost:5173.example.com 不算
    if (rendererUrl && new URL(url).origin === new URL(rendererUrl).origin) return true;
    const p = path.normalize(decodeURIComponent(new URL(url).pathname).replace(/^\/(\w:)/, '$1'));
    return (
      new URL(url).protocol === 'file:' && [rendererFile, ballFile, panelFile].some((f) => p === path.normalize(f))
    );
  } catch {
    return false;
  }
}
/** 懸浮球、系統匣：設定精靈完成後才建立（UI-37 ⑨） */
let ball: Ball | null = null;
let tray: Tray | null = null;
/** 建立懸浮球、系統匣（app ready 後才設定） */
let startShell: () => Promise<void> = async () => {};
/** 換系統匣圖示（09 §22 造型）：系統匣建立後才有；設定的 handler 比系統匣早建立，所以經過這裡 */
let setTraySkin: (skin: BallSkin) => void = () => {};
/** 懸浮球的造型包（09 §22）：內建的（打包後在 resources/skins）＋自己做的（<userData>/skins） */
const BUILTIN_SKINS = resourceDir('skins', '../../skins');
const USER_SKINS = path.join(userData, 'skins');
/** 讀到的造型包；skinLoad 是扣掉畫面檢查 style.css 不過的（大家都用這個） */
let skinsRead: SkinLoad = { packs: [], skins: new Map(), problems: [] };
const skinCssBad = new Map<string, { css: string; reason: string }>();
let skinLoad: SkinLoad = skinsRead;
const reloadSkins = () => {
  skinsRead = loadSkins(BUILTIN_SKINS, USER_SKINS);
  skinLoad = withCssProblems(skinsRead, skinCssBad);
  for (const p of skinsRead.problems) log.warn('造型包讀不進來', p);
};
/** 畫面說某個包的 style.css 不能用：那份 CSS 還是現在讀到的才算；有變才回 true */
const markSkinCssBad = (r: { pack: string; css: string; reason: string }): boolean => {
  const pack = skinsRead.packs.find((p) => p.id === r.pack);
  if (!pack || pack.css !== r.css || skinCssBad.get(r.pack)?.css === r.css) return false;
  log.warn('造型包的 style.css 不能用', { pack: r.pack, reason: r.reason });
  skinCssBad.set(r.pack, { css: r.css, reason: r.reason.slice(0, 200) });
  skinLoad = withCssProblems(skinsRead, skinCssBad);
  return true;
};
const skinDir = (skin: BallSkin) => skinLoad.skins.get(skin)?.dir; // 白球（'ball'）沒有

// 設定和機密：app ready 之後才能用 safeStorage，所以在 whenReady 裡建立
let handlers: Record<string, (args: unknown) => unknown> = {};
/** 任務開新對話執行（task-runner 用，畫面叫不到） */
let startTaskRun: ReturnType<typeof createHandlers>['startTaskRun'] | undefined;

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
  // 懸浮球的小面板（「前往設定」、個人檔案選單）：打開主視窗並切到指定的頁面、設定分類，或新增個人檔案（03 §2.3、UI-38 ④）；
  // 沒給就停在原本那頁（UI-37 ⑧ 先叫出來再問）
  'app.openMainWindow': (to) => {
    const o = (to ?? {}) as Record<string, unknown>;
    showMain(
      o.newProfile === true
        ? { newProfile: true }
        : o.page === 'chat'
          ? { page: 'chat' }
          : o.page === 'settings'
            ? {
                page: 'settings',
                ...(SETTINGS_CATS.includes(o.cat as SettingsCat) ? { cat: o.cat as SettingsCat } : {}),
              }
            : undefined,
    );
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
/** 主視窗上次的大小、位置（設定檔讀好才有；UI-38 ⑪） */
let mainWindowPlace: { saved: () => MainWindowPlace | undefined; save: (p: MainWindowPlace) => void } = {
  saved: () => undefined,
  save: () => {},
};
/** 結束前要做的事（任務的執行收尾）；app ready 後才設定 */
let beforeQuit = () => {};
let quitting = false;
/** 結束的確認視窗開著（連按「結束」只跳一個，UI-37 ⑦） */
let askingQuit = false;
/** 正在進行的回答裡，有幾個是任務（結束時分開數）；app ready 後才設定 */
let isTaskRun: (runId: string) => boolean = () => false;
/** 要畫面換頁（還在載入就等載入完再送） */
let pendingNav: NavigateTo | null = null;
function navigate(to: NavigateTo): void {
  if (mainWin && !mainWin.isDestroyed() && !mainWin.webContents.isLoading())
    mainWin.webContents.send(CHANNELS.navigate, to);
  else pendingNav = to;
}
/** 叫出主視窗；給了 to 就切到那裡（沒給停在原本那頁，UI-37 ⑧） */
function showMain(to?: NavigateTo): BrowserWindow {
  if (!mainWin || mainWin.isDestroyed()) mainWin = createWindow(true);
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
  if (to) navigate(to);
  return mainWin;
}
/**
 * 結束（系統匣「結束」、macOS 的 Cmd+Q，UI-37 ⑦）：有正在進行的回答、任務先確認，回答和任務分開數；
 * 視窗開著時再按一次不會多跳一個
 */
async function quitApp(): Promise<void> {
  if (askingQuit) return;
  const tasksN = [...activeRuns].filter((id) => isTaskRun(id)).length;
  const answersN = activeRuns.size - tasksN;
  if (activeRuns.size) {
    askingQuit = true;
    const what = [answersN ? `${answersN} 則回答` : '', tasksN ? `${tasksN} 個任務` : ''].filter(Boolean).join('、');
    const r = await dialog
      .showMessageBox({
        type: 'question',
        buttons: ['結束', '取消'],
        defaultId: 1,
        cancelId: 1,
        message: `還有 ${what}正在進行，要結束嗎？`,
        detail:
          (answersN ? '回答會停止，下次開啟時會標「沒回答完」，可以按重試。' : '') +
          (tasksN ? '任務這次記成沒做完，會通知你。' : ''),
      })
      .finally(() => (askingQuit = false));
    if (r.response !== 0) return;
  }
  quitting = true;
  app.quit();
}
app.on('second-instance', () => showMain());

// ---- 系統通知（07 §5.5、§5.6、UI-37）：都經過 notes.ts 的 Notifier（暫停只有那裡管）；自動測試時記下來，不真的跳出 ----
const selftestNotes: { title: string; body: string; click: () => void }[] = [];
/** 點了通知：打開它說的地方（app ready 後才設定） */
/** 一般對話停在卡片等你、沒人在看的發通知（UI-37 ②）；設定讀好之後才有 */
let notifyWaiting: () => void = () => {};
let openNote: (n: Note) => void = () => {};
/** 留著通知物件，點了才收得到（Windows 通知中心裡的也算）；最多留 50 個 */
const liveNotes = new Set<Notification>();
function systemNote(note: Note): void {
  const n = new Notification({ title: note.title, body: note.body });
  n.on('click', () => {
    liveNotes.delete(n);
    openNote(note);
  });
  liveNotes.add(n);
  if (liveNotes.size > 50) liveNotes.delete(liveNotes.values().next().value as Notification);
  n.show();
}
/** 選一個檔案或資料夾；父視窗固定用主視窗（選檔是從設定頁開的；不能拿到懸浮球或小面板的視窗） */
async function pickOne(opts: Electron.OpenDialogOptions): Promise<string | null> {
  const parent = mainWin && !mainWin.isDestroyed() ? mainWin : null;
  const r = parent ? await dialog.showOpenDialog(parent, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? null : (r.filePaths[0] ?? null);
}

/** 啟動時選一次：正式用系統通知；自動測試記下來 */
const showNote = SELFTEST
  ? (n: Note) => void selftestNotes.push({ title: n.title, body: n.body, click: () => openNote(n) })
  : systemNote;

/** MCP 登入網址（啟動時選一次）：正式用系統瀏覽器打開；自動測試不開真的瀏覽器，用程式代替使用者按同意 */
const openLoginPage = SELFTEST
  ? async (u: URL) => {
      const r = await fetch(u, { redirect: 'manual' });
      const loc = r.headers.get('location');
      if (loc) await fetch(loc);
    }
  : (u: URL) => shell.openExternal(u.href);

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
    // 使用者看得懂的（UserError）不記；其他的記哪個功能、哪一種錯（Agent 回的帶 code），不記訊息（可能有路徑，08 §3）
    if (!(err instanceof UserError)) log.error('處理請求時出錯', { fn, code, name: (err as Error)?.name });
    return { ok: false, error: { code, message: errText(err) } };
  }
});

// ---- 視窗 ----
function createWindow(show: boolean): BrowserWindow {
  // 上次的大小、位置；放到最大的等真的顯示時再放大（maximize 會把藏著的視窗叫出來）
  const place = mainPlace(
    mainWindowPlace.saved(),
    screen.getAllDisplays().map((d) => d.workArea),
  );
  const win = new BrowserWindow({
    ...place.bounds,
    title: PRODUCT.name,
    show: false,
    webPreferences: secureWebPreferences(),
  });
  if (place.maximized) win.once('show', () => win.maximize());
  if (show) win.show();
  const savePlace = () => {
    if (win.isDestroyed() || win.isMinimized()) return;
    mainWindowPlace.save({ ...win.getNormalBounds(), maximized: win.isMaximized() });
  };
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
  // 在這裡做結束前要做的事（正在跑的任務記成沒做完，2026-12-08 補上）。主視窗一開 App 就建立、按 ✕ 只是隱藏，一定收得到
  win.on('session-end', () => {
    savePlace();
    quitting = true;
    log.info('Windows 關機或登出，App 結束');
    beforeQuit();
    host.stop();
  });
  // 按 ✕：隱藏，不結束（系統匣「結束」才真的結束）；設定精靈還沒完成時沒有系統匣，關掉就是結束（UI-37 ⑨）
  win.on('close', (ev) => {
    savePlace();
    if (quitting) return;
    ev.preventDefault();
    if (tray) win.hide();
    else void quitApp();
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
  onSaveFailed((file) => log.warn('設定檔存不進去，下次存檔再一起寫', { file: path.basename(file) }));
  // 機密：先暖機再逐筆解密；解不開的刪掉並記下是哪個提供者（08 §5，不記內容）
  const secrets = new SecretStore(path.join(userData, 'secrets.bin'), safeStorage);
  const loaded = await secrets.load();
  const cfg = new ConfigStore(userData, secrets);
  // 設定只要存檔就通知所有視窗重讀（不靠每個按鈕自己重讀）；視窗擺在哪裡不算（UI-38 ⑫）
  cfg.onChanged = () => broadcast(CHANNELS.configChanged, null);
  mainWindowPlace = { saved: () => cfg.getSettings().mainWindow, save: (p) => cfg.setMainWindow(p) };
  reloadSkins();
  const clearedNames = cfg.markClearedSecrets(loaded.cleared);
  if (clearedNames.length) log.warn('API Key 解不開，已清除，需要重新輸入', { providers: clearedNames });
  if (loaded.unavailable) log.warn('目前無法使用系統的加密功能，機密暫時讀不到');
  // 外觀（10 §4.7）：Electron 的 nativeTheme 讓所有視窗的「淺色 / 深色」跟著換
  nativeTheme.themeSource = cfg.getSettings().appearance;
  const mcp = new McpStore(userData, secrets);
  // 附上每個個人檔案的授權資料夾和 MCP：Agent 用跟回答時一樣的資料夾樹算還原的確認卡（UI-33）
  suspendedRuns = () =>
    host.request('chat.suspended', {
      profiles: Object.fromEntries(cfg.listProfiles().map((p) => [p.id, placesFor(cfg, mcp, p.id)])),
    } satisfies SuspendedRunsArgs) as Promise<SuspendedRun[]>;
  configureMcp = async () => {
    if (host.status !== 'running') return; // Agent 啟動後會再送一次（syncAgent）
    const ids = [...cfg.mcpEnabledAnywhere()].filter((id) => mcp.has(id));
    // 不再連著的（停用、刪掉的伺服器 × 個人檔案）不留舊的狀態
    for (const [k, st] of mcpStatuses)
      if (!ids.includes(st.serverId) || !cfg.mcpProfilesFor(st.serverId).includes(st.profileId)) mcpStatuses.delete(k);
    await host.request('mcp.configure', { servers: mcp.configs(ids, (id) => cfg.mcpProfilesFor(id)) });
  };
  rememberTools = async (s) => {
    if (!mcp.has(s.serverId)) return;
    mcp.setTools(s.serverId, (await host.request('mcp.listTools', s)) as McpTool[]);
  };

  // ---- 任務（07 §5）：保存、計時、通知 ----
  const tasks = new TaskStore(userData, (id, tool) => mcp.asks(id, tool));
  /** 系統匣滑過去的提示（UI-37 ③④）：產品名稱，助理無法啟動、通知暫停時多一行 */
  const refreshTray = () => {
    if (!tray) return;
    const until = notifier.pausedUntil;
    const lines = [
      PRODUCT.name,
      ...(host.status === 'failed' ? ['助理無法啟動'] : []),
      ...(until ? [`通知暫停到 ${new Date(until).toTimeString().slice(0, 5)}`] : []),
    ];
    tray.setToolTip(lines.join('\n'));
  };
  const notifier = new Notifier({
    userData,
    show: showNote,
    onShown: (shown) => {
      // 提醒真的發出去：記一筆「提醒過了」，球跳（暫停中到點的，恢復時才算，提案-懸浮球 §5）
      const reminders = shown.filter((n) => n.reminder);
      if (!reminders.length) return;
      for (const n of reminders) tasks.addRun(n.reminder!.taskId, { at: n.reminder!.at, status: 'done' });
      tasksChanged();
      // 球跳，點了到哪裡現在就決定：只有一個、它的對話還在 → 小面板打開那段對話；不然主視窗的任務頁
      const one = reminders.length === 1 ? reminders[0]! : null;
      void (one ? resolveOpen(one.open, one.reminder!.taskId) : Promise.resolve(null)).then((to) =>
        ball?.alert(to ?? { page: 'settings', cat: 'tasks' }),
      );
      log.info('提醒到點', { count: reminders.length });
    },
    onPauseChanged: () => refreshTray(),
  });
  // 設定檔都讀完了：讀不出來、改名留著的跳一次通知，點了打開它們所在的資料夾（08 §2、UI-37 ⑤）
  const broken = takeBrokenFiles();
  if (broken.length) {
    log.warn('設定檔讀不出來，原檔改名留著，用預設值開啟', {
      files: broken.map((b) => `${path.basename(b.file)} → ${path.basename(b.kept)}`),
    });
    notifier.post({
      title: '設定檔讀不出來',
      body: `已經另存成 ${broken.map((b) => path.basename(b.kept)).join('、')}，先用預設值開啟`,
      open: { kind: 'folder', path: path.dirname(broken[0]!.kept) },
    });
  }
  // API Key 解不開、清掉了（換了電腦帳號、系統金鑰換了）：跳一則通知，點了到「LLM 提供者」（那裡寫要重新輸入；全面檢查 08F-7：原本只寫日誌）
  if (clearedNames.length)
    notifier.post({
      title: 'API Key 要重新輸入',
      body: `${clearedNames.join('、')} 的 API Key 讀不出來，已經清掉。點這裡到「LLM 提供者」重新輸入`,
      open: { kind: 'settings', cat: 'providers' },
    });
  const tasksChanged = () => {
    broadcast(CHANNELS.tasksChanged, null);
    broadcast(CHANNELS.configChanged, null); // 個人檔案清單的紅點（hasMissed）
  };
  /** 那段對話還在嗎（點提醒的通知、跳動的球：刪掉了就到任務頁） */
  const threadExists = async (profileId: string, threadId: string) => {
    const list = (await host.request('threads.list', { resourceId: profileId }).catch(() => [])) as { id: string }[];
    return list.some((x) => x.id === threadId);
  };
  /** 個人檔案還在才換過去 */
  const existingProfileId = (id?: string) => (id && cfg.listProfiles().some((p) => p.id === id) ? id : undefined);
  /**
   * 通知要打開的地方 → 主視窗（UI-37 ⑤）：對話不在了、提醒沒有對話就到任務頁選好那一筆。
   * 換個人檔案、對話、頁面都交給主視窗一起做（改過沒存的先問，按「繼續編輯」就都不換）
   */
  const resolveOpen = async (o: NoteOpen, taskId?: string): Promise<NavigateTo | null> => {
    if (o.kind === 'folder' || o.kind === 'main') return null;
    if (o.kind === 'settings') return { page: 'settings', cat: o.cat };
    const profileId = existingProfileId(o.profileId);
    const who = profileId ? { profileId } : {};
    if (o.kind === 'tasks')
      return { page: 'settings', cat: 'tasks', ...who, ...(o.taskId ? { taskId: o.taskId } : {}) };
    if (o.threadId && profileId && (await threadExists(profileId, o.threadId)))
      return { page: 'chat', ...who, threadId: o.threadId };
    return taskId ? { page: 'settings', cat: 'tasks', ...who, taskId } : { page: 'chat', ...who };
  };
  openNote = (n) => {
    if (n.reminder) ball?.stopAlert();
    if (n.open.kind === 'folder') return void shell.openPath(n.open.path);
    void resolveOpen(n.open, n.reminder?.taskId).then((to) => showMain(to ?? undefined));
  };
  /** 通知的標題：不是目前個人檔案的，加上名稱，例如「提醒：開會（私人）」 */
  const titleFor = (title: string, profileId: string) => {
    const other =
      profileId !== cfg.currentProfileId ? cfg.listProfiles().find((p) => p.id === profileId)?.name : undefined;
    return other ? `${title}（${other}）` : title;
  };
  /** 助理無法啟動的通知：排隊中的任務也在等它，寫出有幾個（全面檢查 08A-3b：原本排隊的一直等、不說） */
  const agentFailedNote = () => {
    const n = tasks.queuedRuns().length;
    notifier.post({
      title: '助理無法啟動',
      body: `${n ? `有 ${n} 個任務在等助理。` : ''}點這裡打開主視窗，按「重新啟動」`,
      // 停在原本那一頁：對話頁、設定頁、設定精靈都有「重新啟動」（AgentDown）
      open: { kind: 'main' },
    });
  };
  const scheduler = new TaskScheduler(tasks, {
    // 標題「提醒：名稱」，內文是提醒內容（createTask 的 text 欄位說明寫的就是這個，技術驗證 101）；點了打開建立它的對話
    notify: (due) =>
      notifier.post(
        ...due.map(({ task, at, text }): Note => ({
          title: titleFor(`提醒：${task.name}`, task.profileId),
          body: text === task.name ? '' : text,
          open: task.threadId
            ? { kind: 'chat', profileId: task.profileId, threadId: task.threadId }
            : { kind: 'tasks', profileId: task.profileId, taskId: task.id },
          reminder: { taskId: task.id, threadId: task.threadId, profileId: task.profileId, at },
        })),
      ),
    // 讓助理做事到點（或補做）：交給任務執行，排隊、一次開始一個（09 §19 決定 ②）。
    // 助理起不來時排進去也不會開始：再發一則「助理無法啟動」，說有幾個任務在等（全面檢查 08A-3b）
    run: (t, o) => {
      runner.due(t, o.makeup);
      if (host.status === 'failed') agentFailedNote();
    },
    onChanged: tasksChanged,
  });
  /** Skill 改了（全面檢查第二組 3）：用到 Skill 清單的畫面重讀 */
  const onSkillsChanged = () => broadcast(CHANNELS.skillsChanged, null);
  const onTasksChanged = () => {
    scheduler.reschedule();
    tasksChanged();
  };
  // 電腦醒來：睡眠中到點的照常通知（09 §9 決定 ②）
  powerMonitor.on('resume', () => scheduler.reschedule());
  // 任務執行（09 §19）：時間到、馬上執行一次開新對話，打 / 選的在目前的對話；點通知打開那個對話
  const runner = new TaskRunner({
    store: tasks,
    start: (task, thread) => startTaskRun!({ task, thread }),
    stop: (runId) => host.request('chat.stop', { runId }),
    notify: (title, body, open) =>
      notifier.post({
        title: titleFor(title, open.profileId),
        body,
        open: open.threadId
          ? { kind: 'chat', profileId: open.profileId, threadId: open.threadId }
          : { kind: 'tasks', profileId: open.profileId, ...(open.taskId ? { taskId: open.taskId } : {}) },
      }),
    onChanged: tasksChanged,
    suspended: () => suspendedRuns(),
    log,
    ready: () => host.status === 'running',
  });
  host.on('event', (e: ChatEvent) => runner.onEvent(e));
  isTaskRun = (runId) => runner.has(runId);
  // 一般對話停在卡片等你（UI-37 ②）：沒人在看這段對話時發通知，每張卡一次，寫法跟任務的一樣。
  // 卡片出現時看一次；你不看了（小面板收起、主視窗藏起來或換到別的視窗）再看一次。
  // 任務的由 TaskRunner 發；App 重開後補上的暫停中回答（restoreSuspended）不走這裡，不會一開 App 就跳一堆
  /** 還沒發通知的卡：toolCallId → 回答 ID */
  const unseen = new Map<string, string>();
  host.on('event', (e: ChatEvent) => {
    if (e.type !== 'approvalRequired' || runner.has(e.runId)) return;
    unseen.set(e.toolCallId, e.runId);
    notifyWaiting();
  });
  notifyWaiting = () => {
    const focused = !!mainWin && !mainWin.isDestroyed() && mainWin.isVisible() && mainWin.isFocused();
    for (const [toolCallId, runId] of unseen) {
      const e = waitingCard(runId);
      // 已經回覆、停止、結束了：不用發
      if (e?.toolCallId !== toolCallId) {
        unseen.delete(toolCallId);
        continue;
      }
      if ((focused || ball?.state().panel) && cfg.currentThread === e.threadId) continue;
      unseen.delete(toolCallId);
      postWaiting(e, runId);
    }
  };
  const postWaiting = (e: WaitingCard, runId: string) => {
    const profileId = runProfiles.get(runId) ?? cfg.currentProfileId;
    const asked = liveRuns.get(runId)?.sent?.text ?? '';
    void host
      .request('threads.list', { resourceId: profileId })
      .catch(() => [])
      .then((list) => {
        const t = (list as { id: string; title?: string }[]).find((x) => x.id === e.threadId)?.title;
        const name = t || asked.split('\n')[0]!.slice(0, 20) || '對話';
        const [what, body] = e.login
          ? ['等你登入', `${e.login.server} 要重新登入`]
          : e.input
            ? ['等你回答', `${e.input.server} 需要你回答，打開對話回答`]
            : ['等你確認', '有一個操作要先問你，打開對話確認'];
        notifier.post({
          title: titleFor(`${what}：${name}`, profileId),
          body,
          open: { kind: 'chat', profileId, threadId: e.threadId },
        });
      });
  };
  // Agent 第一次運作時對過上次還在執行的任務：還在等確認的接回，其他的記失敗並通知（09 §21）
  host.on('status', (s) => (s === 'running' ? void runner.agentUp() : runner.agentDown()));
  // 助理起不來（短時間當掉太多次，不再自動重啟）：主視窗沒開時看不到輸入框上方那一行，發一則通知（排隊的任務也在等它）
  // 點了到對話頁（設定頁看不到「重新啟動」，UI-37 ③）；系統匣的提示跟著換
  host.on('status', (s) => {
    if (s === 'failed') agentFailedNote();
    refreshTray();
  });

  // Skill（第二版，09 §17）：userData/skills/<內部名稱>/SKILL.md
  const skills = new SkillStore(path.join(userData, 'skills'));

  // 只做一次：Windows 關機時 session-end 先做了，之後如果還有 before-quit 不再做
  beforeQuit = () => {
    beforeQuit = () => {};
    notifier.stop();
    runner.shutdown();
  };

  const created = createHandlers({
    host,
    cfg,
    runTask: (t) => runner.enqueue(t),
    runTaskHere: (t, send) => runner.runHere(t, send),
    mcp,
    mcpStatus,
    configureMcp: () => configureMcp(),
    log,
    userData,
    queuedCopies,
    onCurrentThreadChanged: (id) => broadcast(CHANNELS.currentThread, id),
    onOnboarded: () => startShell(),
    switchProfile: (profileId) => navigate({ profileId }),
    applyAppearance: (a) => {
      nativeTheme.themeSource = a;
    },
    applyBallSkin: (skin) => {
      setTraySkin(skin);
      broadcast(CHANNELS.ballSkin, skinsView(skinLoad, cfg.ballSkin(), cfg.getSettings(), USER_SKINS));
    },
    skins: () => skinLoad,
    skinsFolder: USER_SKINS,
    reloadSkins,
    markSkinCssBad,
    pickFolder: () => pickOne({ title: '選擇要授權的資料夾', properties: ['openDirectory'] }),
    pickSkillFile: () =>
      pickOne({
        title: '選擇要匯入的 SKILL.md',
        properties: ['openFile'],
        filters: [{ name: 'SKILL.md', extensions: ['md'] }],
      }),
    allowFolderArg: DEV || SELFTEST,
    openPath: (p) => shell.openPath(p),
    showInFolder: (p) => shell.showItemInFolder(p),
    trashItem: (p) => shell.trashItem(p),
    pickSavePath: async (defaultName) => {
      const parent = BrowserWindow.getFocusedWindow();
      const opts = { defaultPath: path.join(lastSaveDir ?? app.getPath('downloads'), defaultName) };
      const r = parent ? await dialog.showSaveDialog(parent, opts) : await dialog.showSaveDialog(opts);
      if (r.canceled || !r.filePath) return null;
      lastSaveDir = path.dirname(r.filePath);
      return r.filePath;
    },
    writeClipboardImage: async (p) => {
      const png = nativeImage.createFromPath(p).toPNG();
      if (!png.length) throw new UserError('讀不到這張圖片');
      await clipboard.write([
        new ClipboardItem({ 'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }) }),
      ]);
    },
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
    skills,
    onChatSent: (s, profileId) => {
      const r = liveRuns.get(s.runId) ?? { events: [] };
      liveRuns.set(s.runId, { ...r, sent: s, sentAt: Date.now() });
      runProfiles.set(s.runId, profileId);
      broadcast(CHANNELS.chatSent, s);
    },
    onCardDraft: (c) => broadcast(CHANNELS.cardDraft, c),
    parkedRun: (toolCallId) => {
      for (const runId of liveRuns.keys()) {
        const last = waitingCard(runId);
        if (last?.toolCallId !== toolCallId) continue;
        const profileId = runProfiles.get(runId);
        return profileId
          ? { runId, threadId: last.threadId, profileId, seq: last.seq, ...(last.login ? { login: last.login } : {}) }
          : null;
      }
      return null;
    },
    resumeLogin: (toolCallId) => resumeLogin(toolCallId),
    liveRuns: () => [...liveRuns.values()],
    tasks,
    onTasksChanged,
    onSkillsChanged,
    applyLaunchAtLogin: (on) => {
      // dev 模式不寫進系統的開機項目（不然會把開發用的 Electron 設成開機執行），只存設定（09 §9）
      if (DEV) return log.info('開發模式：開機自動啟動只存設定');
      app.setLoginItemSettings({ openAtLogin: on, args: LOGIN_ARGS });
    },
    // Windows 在「工作管理員 → 啟動應用程式」關掉的，openAtLogin 還是 true：看 executableWillLaunchAtLogin
    launchAtLogin: () => {
      if (DEV) return cfg.getSettings().launchAtLogin;
      const st = app.getLoginItemSettings({ args: LOGIN_ARGS });
      return process.platform === 'win32' ? st.executableWillLaunchAtLogin : st.openAtLogin;
    },
  });
  handlers = created.handlers;
  startTaskRun = created.startTaskRun;
  protocol.handle(ATTACHMENT_SCHEME, (req) => {
    const u = new URL(req.url);
    const threadId = u.hostname;
    const file = decodeURIComponent(u.pathname.slice(1));
    if (!THREAD_ID_RE.test(threadId) || !file || file !== path.basename(file)) return new Response('', { status: 404 });
    return net.fetch(pathToFileURL(path.join(attachmentsDir(userData, threadId), file)).toString());
  });
  // Agent 要 Main 代做的事（03 §3.7）：白名單已在 AgentHost 檢查過
  const agentTable = createAgentRequests({
    cfg,
    log,
    tasks,
    skills,
    mcp,
    mcpStatus,
    userData,
    onTasksChanged,
    onSkillsChanged,
    openLoginPage,
    shrinkImage,
    trashItem: (p) => shell.trashItem(p),
  });
  agentRequests = async (fn, args) => agentTable[fn](args);
  // MCP 設定、Agent 的請求都準備好了：Agent 已經在運作的話，現在送 MCP 設定、找回暫停中的回答
  mainReady = true;
  syncAgent();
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
  for (const ev of ['blur', 'hide', 'minimize'] as const) win.on(ev as 'blur', () => notifyWaiting());

  // 系統匣（09 §9 決定 ①④）；圖示打包後在 resources/tray
  const iconDir = resourceDir('tray', '../../resources');
  // 其他 App 全螢幕時自動隱藏（09 §10 6c；只有 Windows）
  let fsDetectOk = false;
  /** 最後一次偵測的結果（自動測試看得到） */
  let fsLast: unknown = null;
  /** 自動測試時暫停偵測（不然手動叫球藏起來，下一次偵測又叫回來） */
  let fsPaused = false;
  /**
   * 懸浮球、系統匣、全螢幕偵測：設定精靈按了「開始使用」才出現（UI-37 ⑨，精靈還沒完成時從它們點「設定」只會看到精靈）。
   * 已經完成過的，開 App 就出現
   */
  let shellStarted = false;
  startShell = async () => {
    if (shellStarted) return;
    shellStarted = true;
    // 懸浮球（09 §10）：主視窗開著時去邊緣偷看
    ball = new Ball({
      cfg,
      log,
      load: (w, page) => {
        if (rendererUrl) void w.loadURL(rendererUrl.replace(/\/?$/, `/${page}.html`));
        else void w.loadFile(page === 'ball' ? ballFile : panelFile);
      },
      // 點正在跳的球（UI-37 ⑤）：只有一個提醒、對話還在 → 小面板打開那段對話（ball-state 展開）；不然打開主視窗的任務頁
      onAlertClicked: (to) => {
        // 對話：小面板已經展開，主視窗停在原本那頁，只換個人檔案和對話
        if (to.page === 'chat') {
          const { page: _p, ...rest } = to;
          navigate(rest);
        } else showMain(to);
      },
      onPanelHidden: () => notifyWaiting(),
      onLoaded: (w) => w.webContents.send(CHANNELS.agentStatus, host.status),
      // 跟系統匣的「打開主頁面」「設定」同一條（showMain）：打開主頁面不換頁，設定回到上次停的分類（全面檢查 05-22、03-58）
      openMain: (page) => void showMain(page ? { page } : undefined),
      newChat: () => handlers['threads.setCurrent']?.(null),
      pauseItem: () => notifier.menuItem(),
    });
    ball.create();
    ball.setMainOpen(!!mainWin && !mainWin.isDestroyed() && mainWin.isVisible());
    // 每 0.5 秒看最前面的視窗是不是蓋滿球所在的螢幕；小面板開著時不藏（狀態機決定，ball-state.ts）
    void createDetector().then(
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
          message: errText(e).slice(0, 300),
        }),
    );
    tray = createTray({
      icon: () => trayIcon(iconDir, skinDir(cfg.ballSkin())),
      ballHidden: () => ball?.hidden ?? false,
      setBallHidden: (h) => ball?.setHidden(h),
      openMain: () => void showMain(),
      openSettings: () => void showMain({ page: 'settings' }),
      pauseItem: () => notifier.menuItem(),
      quit: () => void quitApp(),
    });
    const t = tray;
    setTraySkin = (skin) => t.setImage(trayIcon(iconDir, skinDir(skin)));
    refreshTray();
  };
  if (cfg.getSettings().onboarded) await startShell();

  // 啟動時錯過的（App 沒開時到點）：只發一則；點了打開任務頁（有錯過的個人檔案，07 §5「任務和個人檔案」）
  const missed = scheduler.start();
  if (missed.length) {
    const withMissed = tasks.profilesWithMissed();
    // 點了到哪個個人檔案的任務頁：有「錯過」紅點的優先（目前的優先），只有重複提醒錯過時到第一個錯過的
    const target = withMissed.has(cfg.currentProfileId)
      ? cfg.currentProfileId
      : (cfg.listProfiles().find((p) => withMissed.has(p.id))?.id ?? missed[0]!.profileId);
    const one = new Set(missed.map((t) => t.profileId));
    notifier.post({
      title:
        one.size === 1
          ? titleFor(`錯過的任務：${missed.length} 個`, missed[0]!.profileId)
          : `錯過的任務：${missed.length} 個`,
      // 好幾個個人檔案的：別的個人檔案的在名稱後面加個人檔案（跟一個時標題的寫法一樣，全面檢查 08G-19）
      body: missed.map((t) => (one.size === 1 ? t.name : titleFor(t.name, t.profileId))).join('、'),
      open: { kind: 'tasks', ...(target ? { profileId: target } : {}) },
    });
  }
  // 暫停通知存起來的（UI-37 ④）：還在暫停就等到時間；已經過了的現在發
  notifier.start();

  if (SELFTEST) {
    const ok = await runSelftest({
      host,
      win,
      logsDir,
      userData,
      debug: (fn) => host.request(fn),
      notes: selftestNotes,
      scheduler,
      notifier,
      tasks,
      // 懸浮球、系統匣、全螢幕偵測在設定精靈完成後才建立（自動測試中途才完成精靈）：用的時候才拿
      get tray() {
        return tray!;
      },
      get ball() {
        return ball!;
      },
      get fsDetectOk() {
        return fsDetectOk;
      },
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

// macOS 的 Cmd+Q、應用程式選單的「結束」：跟系統匣「結束」一樣先確認（UI-37 ⑦）。
// quitApp 確認過、Windows 關機（session-end）都先設好 quitting；自動測試用 app.exit，不經過這裡
app.on('before-quit', (ev) => {
  if (!quitting) {
    ev.preventDefault();
    void quitApp();
    return;
  }
  beforeQuit();
  log.info('App 結束');
  host.stop();
});
// 視窗都關了也不結束：App 留在系統匣（07 §5.7）
app.on('window-all-closed', () => {});
// macOS：點 Dock 圖示打開主視窗
app.on('activate', () => showMain());
