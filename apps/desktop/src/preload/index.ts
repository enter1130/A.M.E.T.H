// preload：畫面和 Main 之間唯一的窗口，只開放 window.<介面名稱> 這組功能（docs/03 §2）
// 視窗開了 sandbox，這裡只能用 electron 的 contextBridge、ipcRenderer
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import {
  CHANNELS,
  PRODUCT,
  type AgentStatus,
  type BallView,
  type DroppedFile,
  type PanelOpen,
  type BallSkinsView,
  type NavigateTo,
  type AppApi,
  type ChatEvent,
  type CardDraftChange,
  type ChatSent,
  type McpStatus,
  type RendererFunction,
} from '@projecta/shared';

type Envelope = { ok: true; result?: unknown } | { ok: false; error: { code: string; message: string } };

async function invoke<T>(fn: RendererFunction, args?: unknown): Promise<T> {
  const r = (await ipcRenderer.invoke(CHANNELS.invoke, fn, args)) as Envelope;
  if (!r.ok) throw new Error(r.error.message);
  return r.result as T;
}

function subscribe<T>(channel: string, handler: (v: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, v: T) => handler(v);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

// Agent 狀態：記住最後一次，畫面晚一點訂閱也拿得到目前狀態
let lastStatus: AgentStatus | null = null;
ipcRenderer.on(CHANNELS.agentStatus, (_e, s: AgentStatus) => {
  lastStatus = s;
});

const api: AppApi = {
  chat: {
    send: (args) => invoke('chat.send', args),
    stop: (runId) => invoke('chat.stop', { runId }),
    onEvent: (handler) => subscribe<ChatEvent>(CHANNELS.chatEvent, handler),
    onSent: (handler) => subscribe<ChatSent>(CHANNELS.chatSent, handler),
    live: () => invoke('chat.live'),
    respondApproval: (toolCallId, decision, content) =>
      invoke('chat.respondApproval', { toolCallId, decision, ...(content !== undefined ? { content } : {}) }),
    verifyLogin: (toolCallId, reopen) => invoke('chat.verifyLogin', { toolCallId, reopen: !!reopen }),
    cardDraft: (toolCallId) => invoke('chat.cardDraft', toolCallId),
    setCardDraft: (change) => invoke('chat.setCardDraft', change),
    onCardDraft: (handler) => subscribe<CardDraftChange>(CHANNELS.cardDraft, handler),
  },
  mcp: {
    list: () => invoke('mcp.list'),
    save: (input) => invoke('mcp.save', input),
    addMany: (inputs) => invoke('mcp.addMany', inputs),
    usage: (serverId) => invoke('mcp.usage', serverId),
    delete: (serverId) => invoke('mcp.delete', serverId),
    setEnabled: (serverId, enabled) => invoke('mcp.setEnabled', { serverId, enabled }),
    setToolPermission: (serverId, tool, permission) => invoke('mcp.setToolPermission', { serverId, tool, permission }),
    listTools: (serverId) => invoke('mcp.listTools', serverId),
    reconnect: (serverId) => invoke('mcp.reconnect', serverId),
    login: (serverId) => invoke('mcp.login', serverId),
    cancelLogin: (serverId) => invoke('mcp.cancelLogin', serverId),
    logout: (serverId) => invoke('mcp.logout', serverId),
    onStatusChanged: (handler) => subscribe<McpStatus>(CHANNELS.mcpStatus, handler),
  },
  memory: {
    get: () => invoke('memory.get'),
    update: (text, base) => invoke('memory.update', { text, base }),
  },
  skills: {
    list: () => invoke('skills.list'),
    get: (id) => invoke('skills.get', id),
    save: (draft, id) => invoke('skills.save', { draft, id }),
    usage: (id) => invoke('skills.usage', id),
    delete: (id) => invoke('skills.delete', id),
    setEnabled: (id, enabled) => invoke('skills.setEnabled', { id, enabled }),
    pickImport: () => invoke('skills.pickImport'),
    onChanged: (handler) => subscribe<void>(CHANNELS.skillsChanged, handler),
  },
  ball: {
    press: (down) => invoke('ball.press', down),
    dragStart: () => invoke('ball.dragStart'),
    dragEnd: () => invoke('ball.dragEnd'),
    click: () => invoke('ball.click'),
    getView: () => invoke('ball.getView'),
    menu: () => invoke('ball.menu'),
    dropFiles: (paths) => invoke('ball.dropFiles', paths),
    onView: (handler) => subscribe<BallView>(CHANNELS.ballView, handler),
  },
  panel: {
    ready: (seq) => invoke('panel.ready', seq),
    closed: (seq) => invoke('panel.closed', seq),
    requestClose: () => invoke('panel.requestClose'),
    setState: (s) => invoke('panel.setState', s),
    onOpen: (handler) => subscribe<PanelOpen>(CHANNELS.panelOpen, handler),
    onFiles: (handler) => subscribe<DroppedFile[]>(CHANNELS.panelFiles, handler),
  },
  tasks: {
    list: () => invoke('tasks.list'),
    ack: (taskId) => invoke('tasks.ack', taskId),
    save: (draft, id, base) => invoke('tasks.save', { draft, id, base }),
    setPaused: (id, paused) => invoke('tasks.setPaused', { id, paused }),
    remove: (id) => invoke('tasks.remove', id),
    runNow: (id) => invoke('tasks.runNow', id),
    onChanged: (handler) => subscribe<void>(CHANNELS.tasksChanged, handler),
  },
  folders: {
    list: () => invoke('folders.list'),
    own: () => invoke('folders.own'),
    openOwn: () => invoke('folders.openOwn'),
    // 參數只有開發和自動測試時 Main 才接受（畫面測試操作不了系統的選擇資料夾視窗）
    add: (...a: unknown[]) => invoke('folders.add', a[0]),
    pick: (taken: string[], ...a: unknown[]) => invoke('folders.pick', { taken, path: a[0] }),
    remove: (folder) => invoke('folders.remove', folder),
  },
  threads: {
    list: () => invoke('threads.list'),
    get: (threadId) => invoke('threads.get', threadId),
    delete: (threadId) => invoke('threads.delete', threadId),
    rename: (threadId, title) => invoke('threads.rename', { threadId, title }),
    getCurrent: () => invoke('threads.getCurrent'),
    setCurrent: (threadId) => invoke('threads.setCurrent', threadId),
    onCurrentChanged: (handler) => subscribe<string | null>(CHANNELS.currentThread, handler),
  },
  providers: {
    list: () => invoke('providers.list'),
    save: (input) => invoke('providers.save', input),
    delete: (providerId) => invoke('providers.delete', providerId),
    setModel: (choice) => invoke('providers.setModel', choice),
    test: (draft) => invoke('providers.test', draft),
    catalog: () => invoke('providers.catalog'),
  },
  profiles: {
    list: () => invoke('profiles.list'),
    getCurrent: () => invoke('profiles.getCurrent'),
    setCurrent: (profileId) => invoke('profiles.setCurrent', profileId),
    switchTo: (profileId) => invoke('profiles.switchTo', profileId),
    create: (input) => invoke('profiles.create', input),
    update: (update) => invoke('profiles.update', update),
    delete: (profileId) => invoke('profiles.delete', profileId),
  },
  app: {
    info: () => invoke('app.info'),
    onAgentStatus: (handler) => {
      if (lastStatus) handler(lastStatus);
      return subscribe<AgentStatus>(CHANNELS.agentStatus, handler);
    },
    restartAgent: () => invoke('app.restartAgent'),
    openLogsFolder: () => invoke('app.openLogsFolder'),
    // 附件的路徑：沙盒裡讀不到檔案，只拿路徑交給 Main 檢查和複製（07 §4.5）
    pathForFile: (file) => webUtils.getPathForFile(file),
    pasteImage: () => invoke('app.pasteImage'),
    getSettings: () => invoke('app.getSettings'),
    openPath: (p) => invoke('app.openPath', p),
    showInFolder: (p) => invoke('app.showInFolder', p),
    saveCopyAs: (p) => invoke('app.saveCopyAs', p),
    copyImage: (p) => invoke('app.copyImage', p),
    openExternal: (url) => invoke('app.openExternal', url),
    openLocalLink: (href, reveal) => invoke('app.openLocalLink', { href, reveal }),
    finishOnboarding: () => invoke('app.finishOnboarding'),
    setAppearance: (appearance) => invoke('app.setAppearance', appearance),
    onConfigChanged: (handler) => subscribe<void>(CHANNELS.configChanged, handler),
    ballSkins: () => invoke('app.ballSkins'),
    trySkinPhrase: (text) => invoke('app.trySkinPhrase', text),
    setBallSkin: (skin) => invoke('app.setBallSkin', skin),
    openSkinsFolder: () => invoke('app.openSkinsFolder'),
    reloadSkins: () => invoke('app.reloadSkins'),
    skinCssBad: (r) => invoke('app.skinCssBad', r),
    onBallSkinsChanged: (handler) => subscribe<BallSkinsView>(CHANNELS.ballSkin, handler),
    setMaxSteps: (n) => invoke('app.setMaxSteps', n),
    setLaunchAtLogin: (on) => invoke('app.setLaunchAtLogin', on),
    openMainWindow: (to) => invoke('app.openMainWindow', to),
    onNavigate: (handler) => subscribe<NavigateTo>(CHANNELS.navigate, handler),
  },
};

contextBridge.exposeInMainWorld(PRODUCT.apiName, api);
