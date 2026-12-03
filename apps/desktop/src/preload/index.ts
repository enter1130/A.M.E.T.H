// preload：畫面和 Main 之間唯一的窗口，只開放 window.<介面名稱> 這組功能（docs/03 §2）
// 視窗開了 sandbox，這裡只能用 electron 的 contextBridge、ipcRenderer
import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import {
  CHANNELS,
  PRODUCT,
  type AgentStatus,
  type BallView,
  type PanelOpen,
  type Appearance,
  type BallSkinsView,
  type NavigateTo,
  type AppApi,
  type ChatEvent,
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
  },
  mcp: {
    list: () => invoke('mcp.list'),
    parseJson: (text) => invoke('mcp.parseJson', text),
    save: (input) => invoke('mcp.save', input),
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
    update: (text) => invoke('memory.update', text),
  },
  skills: {
    list: () => invoke('skills.list'),
    get: (id) => invoke('skills.get', id),
    save: (draft, id) => invoke('skills.save', { draft, id }),
    delete: (id) => invoke('skills.delete', id),
    setEnabled: (id, enabled) => invoke('skills.setEnabled', { id, enabled }),
    pickImport: () => invoke('skills.pickImport'),
  },
  activity: {
    get: () => invoke('activity.get'),
    set: (u) => invoke('activity.set', u),
    today: () => invoke('activity.today'),
    remove: (app, title) => invoke('activity.remove', { app, title }),
    pause: (on) => invoke('activity.pause', on),
    onChanged: (handler) => subscribe<void>(CHANNELS.activityChanged, handler),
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
    onFiles: (handler) => subscribe<string[]>(CHANNELS.panelFiles, handler),
  },
  tasks: {
    list: () => invoke('tasks.list'),
    cancel: (taskId) => invoke('tasks.cancel', taskId),
    save: (draft, id) => invoke('tasks.save', { draft, id }),
    setPaused: (id, paused) => invoke('tasks.setPaused', { id, paused }),
    remove: (id) => invoke('tasks.remove', id),
    runNow: (id) => invoke('tasks.runNow', id),
    onChanged: (handler) => subscribe<void>(CHANNELS.tasksChanged, handler),
  },
  folders: {
    list: () => invoke('folders.list'),
    // 參數只有開發和自動測試時 Main 才接受（畫面測試操作不了系統的選擇資料夾視窗）
    add: (...a: unknown[]) => invoke('folders.add', a[0]),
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
    setApiKey: (providerId, key) => invoke('providers.setApiKey', { providerId, key }),
    setModel: (choice) => invoke('providers.setModel', choice),
    test: (providerId) => invoke('providers.test', providerId),
    catalog: () => invoke('providers.catalog'),
  },
  profiles: {
    list: () => invoke('profiles.list'),
    getCurrent: () => invoke('profiles.getCurrent'),
    setCurrent: (profileId) => invoke('profiles.setCurrent', profileId),
    create: (input) => invoke('profiles.create', input),
    update: (update) => invoke('profiles.update', update),
    delete: (profileId) => invoke('profiles.delete', profileId),
    onChanged: (handler) => subscribe<void>(CHANNELS.profilesChanged, handler),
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
    getSettings: () => invoke('app.getSettings'),
    openPath: (p) => invoke('app.openPath', p),
    showInFolder: (p) => invoke('app.showInFolder', p),
    openExternal: (url) => invoke('app.openExternal', url),
    openLocalLink: (p) => invoke('app.openLocalLink', p),
    finishOnboarding: () => invoke('app.finishOnboarding'),
    setAppearance: (appearance) => invoke('app.setAppearance', appearance),
    onAppearanceChanged: (handler) => subscribe<Appearance>(CHANNELS.appearance, handler),
    toggleBallSkin: (skin) => invoke('app.toggleBallSkin', skin),
    ballSkins: () => invoke('app.ballSkins'),
    trySkinPhrase: (text) => invoke('app.trySkinPhrase', text),
    setBallSkin: (skin) => invoke('app.setBallSkin', skin),
    openSkinsFolder: () => invoke('app.openSkinsFolder'),
    reloadSkins: () => invoke('app.reloadSkins'),
    onBallSkinsChanged: (handler) => subscribe<BallSkinsView>(CHANNELS.ballSkin, handler),
    setMaxSteps: (n) => invoke('app.setMaxSteps', n),
    setLaunchAtLogin: (on) => invoke('app.setLaunchAtLogin', on),
    setAssistantName: (name) => invoke('app.setAssistantName', name),
    openMainWindow: (page) => invoke('app.openMainWindow', page),
    onNavigate: (handler) => subscribe<NavigateTo>(CHANNELS.navigate, handler),
  },
};

contextBridge.exposeInMainWorld(PRODUCT.apiName, api);
