import type { SkillDetail, SkillDraft, SkillSummary } from './skills.js';
// 畫面用的介面 window.<PRODUCT.apiName>（docs/03 §2）
import type { ApprovalDecision, ChatEvent } from './events.js';
import type {
  AnswerTiming,
  Appearance,
  BallSkin,
  BallSkinsView,
  AttachmentInfo,
  FolderEntry,
  AppSettings,
  CatalogProvider,
  MemorySave,
  ModelChoice,
  Profile,
  ProfileInput,
  ProfileSummary,
  ProfileUpdate,
  ProviderInfo,
  ProviderDraft,
  ProviderInput,
  ProviderTestResult,
  TaskCardInfo,
  ThreadMessage,
  ThreadPart,
  ThreadSummary,
} from './models.js';
import type { McpPermission, McpServerInfo, McpServerInput, McpStatus, McpToolInfo } from './mcp.js';
import { PRODUCT } from './product.js';
import type { TaskDraft, TaskInfo } from './tasks.js';

/** Agent 的狀態（03 §5）：運作中、重新啟動中、無法啟動 */
export type AgentStatus = 'running' | 'restarting' | 'failed';

/** 送出的一個附件：檔案路徑、顯示的名稱 */
export interface SendAttachment {
  path: string;
  name: string;
}

export interface ChatSendArgs {
  /** 對話 ID；新對話可以不填 */
  threadId?: string;
  /** 提問的文字，不能空白（只有附件不能送，Main 和 Agent 都擋；打 / 選任務卡時才可以空白，見 task） */
  text: string;
  /**
   * 附件（07 §4），最多 5 個：檔案路徑（畫面用 app.pathForFile 取得）和顯示的名稱。
   * 重試時送的是紀錄裡那則提問的附件：路徑是這個對話附件資料夾裡的複本，Main 直接用、不再複製，名稱照原本的
   */
  attachments?: SendAttachment[];
  /** 打 / 指定的 Skill（內部名稱；要在這個個人檔案啟用，09 §17） */
  skill?: string;
  /** 打 / 選的任務卡（任務 ID，09 §19 決定 ⑤）：text 是補充的話，可以空白；Main 組成提問（任務的指令，補充的話接在後面） */
  task?: string;
  /** 任務的回答按「繼續」（跟 task 一起）：提問就是 text（「繼續」），不組任務的指令；一樣帶任務的預先允許、記一筆執行 */
  continued?: boolean;
}

export interface ChatSendResult {
  runId: string;
  threadId: string;
  /** 同一個對話前面還有回答沒結束，這則排在後面、還沒開始（04 §8） */
  queued?: boolean;
  /** 附件（複製好的），畫面顯示在提問氣泡上方 */
  attachments?: AttachmentInfo[];
}

/** 送出了一則提問（chat.onSent）：Main 通知所有視窗，主視窗和懸浮球小面板都畫出提問氣泡（2026-11-30） */
export interface ChatSent {
  runId: string;
  threadId: string;
  text: string;
  attachments?: AttachmentInfo[];
  /** 打 / 指定的 Skill：回答一開始就顯示「使用了 Skill：名稱」（10 §8） */
  skill?: { id: string; name: string };
  /** 打 / 選的任務卡：回答一開始就顯示「執行任務：名稱」（09 §19 決定 ⑤） */
  taskCard?: TaskCardInfo;
  /** 提問的時間（ISO）：App 重開後補上暫停中的回答時才有（用存好的那則提問的時間，09 §21） */
  at?: string;
  /**
   * App 重開後補上暫停中的回答時才有：暫停前存好的內容（文字、思考、做完的步驟，不含在等確認的那一步）和秒數、確認的決定。
   * 畫面從這裡接著顯示（原本只補等確認的那一步，前面做過的步驟看起來像不見了，2026-12-15）
   */
  stored?: { parts: ThreadPart[]; timing?: AnswerTiming };
}

/**
 * 確認卡改了一欄（建立 / 修改任務、新增 / 修改 Skill、MCP 要你填的資料；全面檢查）：Main 記著、通知所有視窗，
 * 主視窗和小面板開著同一張卡時兩邊是同一份，按「新增」「儲存」「送出」送的就是兩邊一起改的
 */
export interface CardDraftChange {
  toolCallId: string;
  field: string;
  value: unknown;
  /** 改的那個視窗（Main 通知回來時，自己改的不用再套一次） */
  from: string;
}

/** 進行中的回答（chat.live）：畫面載入時補上，接得上正在進行的回答 */
export interface LiveRunEvents {
  sent?: ChatSent;
  /** Main 收到提問、每個事件的時間：畫面後來才載入時，秒數照這個算，不是補上的時間（全面檢查 08B-31） */
  sentAt?: number;
  events: (ChatEvent & { at: number })[];
}

export interface AppInfo {
  name: string;
  version: string;
  platform: string;
  electron: string;
}

/** 取消訂閱 */
type Unsubscribe = () => void;

export interface AppApi {
  chat: {
    send(args: ChatSendArgs): Promise<ChatSendResult>;
    stop(runId: string): Promise<void>;
    onEvent(handler: (event: ChatEvent) => void): Unsubscribe;
    /** 任何一個視窗送出提問後（包含自己）；另一個視窗靠這個顯示提問氣泡和排隊中的提問 */
    onSent(handler: (sent: ChatSent) => void): Unsubscribe;
    /** 進行中的回答：畫面載入（或重新載入）時拿來補上，之後再接著收新的事件（流水號重複的略過） */
    live(): Promise<LiveRunEvents[]>;
    /** 回覆「需要確認」（04 §5、09 §21：接回暫停中的回答）：允許 / 一律允許（只在這個對話）/ 拒絕；content：可以改內容的卡片（新增 Skill、新增任務）改好的內容 */
    respondApproval(toolCallId: string, decision: ApprovalDecision, content?: unknown): Promise<void>;
    /**
     * 「需要登入」的卡（UI-14、技術驗證 40）：在瀏覽器打開那個 MCP 伺服器的登入頁（用暫停的那個回答的個人檔案）；
     * reopen：已經打開了、使用者按「重新打開」。驗證完 Main 自動接回那個回答；取消用 respondApproval 的 deny。
     * 已經登入好了再呼叫：等接回的結果，接不回時丟原因（UI-31）
     */
    verifyLogin(toolCallId: string, reopen?: boolean): Promise<void>;
    /** 確認卡改到一半的內容（欄位 → 值）：卡片出現時拿，另一個視窗已經改的照它；確認結束了是空的 */
    cardDraft(toolCallId: string): Promise<Record<string, unknown>>;
    /** 改了確認卡的一欄：Main 記下來、通知所有視窗（確認已經結束就不記） */
    setCardDraft(change: CardDraftChange): Promise<void>;
    onCardDraft(handler: (change: CardDraftChange) => void): Unsubscribe;
  };
  /** 授權資料夾（07 §3.3、§7.5）、助理的資料夾（UI-34）：作用在目前的個人檔案 */
  folders: {
    /** 授權的資料夾；找不到的（改名、刪掉、隨身碟拔掉）帶 missing，設定頁那一列寫找不到、打招呼不算它（全面檢查） */
    list(): Promise<FolderEntry[]>;
    /** 助理的資料夾在電腦上的位置 */
    own(): Promise<string>;
    /** 用檔案總管打開助理的資料夾 */
    openOwn(): Promise<void>;
    /** 打開系統的選擇資料夾視窗；不能加時回傳原因 */
    add(): Promise<{ added: string | null; reason?: string }>;
    /** 新增個人檔案的表單（UI-39）：選一個資料夾、跟已經選的一起檢查能不能加，不存；不能加時回傳原因 */
    pick(taken: string[]): Promise<{ picked: string | null; reason?: string }>;
    remove(folder: string): Promise<void>;
  };
  threads: {
    list(): Promise<ThreadSummary[]>;
    get(threadId: string): Promise<ThreadMessage[]>;
    delete(threadId: string): Promise<void>;
    rename(threadId: string, title: string): Promise<void>;
    /** 目前的對話；新對話時是 null（03 §7） */
    getCurrent(): Promise<string | null>;
    setCurrent(threadId: string | null): Promise<void>;
    onCurrentChanged(handler: (threadId: string | null) => void): Unsubscribe;
  };
  providers: {
    list(): Promise<ProviderInfo[]>;
    /** 新增或修改，Key 一起存（UI-35）；回傳提供者的 ID */
    save(input: ProviderInput): Promise<string>;
    delete(providerId: string): Promise<void>;
    setModel(choice: ModelChoice): Promise<void>;
    /** 測試畫面上現在填的（還沒存） */
    test(draft: ProviderDraft): Promise<ProviderTestResult>;
    catalog(): Promise<CatalogProvider[]>;
  };
  /** MCP 伺服器（07 §7.5）：伺服器共用，開關作用在目前的個人檔案 */
  mcp: {
    list(): Promise<McpServerInfo[]>;
    save(input: McpServerInput): Promise<string>;
    /** 貼上 JSON 一次新增好幾個：有一個不行就都不新增（UI-36 ④）；回傳新伺服器的 ID */
    addMany(inputs: McpServerInput[]): Promise<string[]>;
    /** 刪除前列出受影響的：需要它的 Skill、預先允許了它的工具的任務（UI-36 ⑤） */
    usage(serverId: string): Promise<{ skills: string[]; tasks: string[] }>;
    delete(serverId: string): Promise<void>;
    setEnabled(serverId: string, enabled: boolean): Promise<void>;
    setToolPermission(serverId: string, tool: string, permission: McpPermission): Promise<void>;
    /** 上次連上時讀到的工具和權限（沒連上也有，UI-36 ①） */
    listTools(serverId: string): Promise<McpToolInfo[]>;
    /** 設定頁的「重新連線」：目前個人檔案那一條 */
    reconnect(serverId: string): Promise<void>;
    /** OAuth（09 §13）：在目前的個人檔案登入（打開系統瀏覽器，結果用狀態事件通知）、取消、登出 */
    login(serverId: string): Promise<void>;
    cancelLogin(serverId: string): Promise<void>;
    logout(serverId: string): Promise<void>;
    onStatusChanged(handler: (status: McpStatus) => void): Unsubscribe;
  };
  /** 長期記憶（07 §6.2）：目前個人檔案的記憶，一段文字；清除就是存成空白 */
  memory: {
    get(): Promise<string>;
    /** base：開始編輯時的內容（UI-40），跟現在的不一樣就不存、回 changed；清除不帶 */
    update(text: string, base?: string): Promise<MemorySave>;
  };
  /** Skill（第二版，07 §5.9、10 §8、UI-06）：所有個人檔案共用，開關只影響目前的個人檔案 */
  skills: {
    list(): Promise<SkillSummary[]>;
    get(id: string): Promise<SkillDetail>;
    /** 新增（沒給 id，自動在目前的個人檔案啟用）或修改；回傳內部名稱 */
    save(draft: SkillDraft, id?: string): Promise<string>;
    /** 刪除前：等待中、指定了它的任務名稱（所有個人檔案，UI-40） */
    usage(id: string): Promise<{ tasks: string[] }>;
    delete(id: string): Promise<void>;
    setEnabled(id: string, enabled: boolean): Promise<void>;
    /** 匯入：打開系統的選檔視窗選 SKILL.md，讀成草稿給畫面確認；取消回傳 null */
    pickImport(): Promise<{ draft: SkillDraft; skipped: number; dropped: string[] } | null>;
    /** Skill 新增、修改、刪除、開關後（設定頁、對話裡都算，全面檢查第二組 3）：用到 Skill 清單的畫面重讀 */
    onChanged(handler: () => void): () => void;
  };
  /** 懸浮球視窗專用（09 §10）：主視窗的頁面不能呼叫 */
  ball: {
    /** 按住球 / 放開（Main 判斷點穿用：按住時一直接收滑鼠，09 §20） */
    press(down: boolean): Promise<void>;
    /** 拖曳：開始時記下游標和球的距離，之後 Main 跟著游標移動視窗；放開時記住位置 */
    dragStart(): Promise<void>;
    dragEnd(): Promise<void>;
    /** 點一下球（沒拖動）：正在跳就停、切到那個提醒的對話、展開小面板；不然展開 / 收起小面板（Main 決定） */
    click(): Promise<void>;
    /** 頁面開好時問一次目前的狀態（之後的變化由 onView 送來） */
    getView(): Promise<BallView>;
    /** 右鍵：系統的右鍵選單（打開主頁面、新對話、設定，09 §18 決定 ②） */
    menu(): Promise<void>;
    /** 檔案拖到球上：展開小面板、放進附件 */
    dropFiles(paths: string[]): Promise<void>;
    /** Main → 球：整份狀態（偷看、提醒、小面板、出現 / 隱藏），有變才送 */
    onView(handler: (v: BallView) => void): Unsubscribe;
  };
  /** 懸浮球的小面板視窗專用（09 §18）：主視窗和球的頁面不能呼叫 */
  panel: {
    /** 展開好了（帶 Main 送來的編號；Main 收到才算展開，09 §20 #1） */
    ready(seq: number): Promise<void>;
    /** 收起動畫播完（帶編號）：Main 才把視窗藏起來 */
    closed(seq: number): Promise<void>;
    /** 請 Main 收起（Esc、點到別的地方） */
    requestClose(): Promise<void>;
    /** 輸入中 / 送出：Main 轉給球 */
    setState(s: { typing?: boolean; sent?: boolean }): Promise<void>;
    /** Main → 面板：展開（往哪邊）或收起（instant：不播動畫，例如開始拖球） */
    onOpen(handler: (o: PanelOpen) => void): Unsubscribe;
    /** Main → 面板：拖到球上的檔案（含不支援的：面板照主視窗的規則收、說原因，UI-38 ③） */
    onFiles(handler: (files: DroppedFile[]) => void): Unsubscribe;
  };
  /** 任務（07 §5、10 §4.6）：目前個人檔案的錯過、等待中、已結束；在對話中（助理的工具）或設定頁建立 */
  tasks: {
    list(): Promise<TaskInfo[]>;
    /** 錯過的按「知道了」：移到已結束 */
    ack(taskId: string): Promise<void>;
    /**
     * 設定頁新增（沒給 id，不屬於任何對話）或修改任務（09 §19）；回傳任務 ID。對話中的「新增任務」卡由工具存（09 §21 決定 ③）。
     * 修改時 base 是打開時的內容：跟現在存的不一樣（別的地方改過）就不存（TASK_CHANGED，全面檢查 08A-15）
     */
    save(draft: TaskDraft, id?: string, base?: TaskDraft): Promise<string>;
    /** 暫停 / 繼續重複的任務（設定頁的開關） */
    setPaused(id: string, paused: boolean): Promise<void>;
    /** 刪除任務（設定頁）：不管狀態，真的刪掉 */
    remove(id: string): Promise<void>;
    /** 讓助理做事的任務馬上執行一次（不影響排程；開新對話，跟時間到一樣） */
    /** started：開始了；queued：排著（前面還有任務在跑，或助理還沒啟動） */
    runNow(id: string): Promise<'started' | 'queued'>;
    onChanged(handler: () => void): Unsubscribe;
  };
  profiles: {
    list(): Promise<ProfileSummary[]>;
    getCurrent(): Promise<Profile>;
    setCurrent(profileId: string): Promise<void>;
    /** 從個人檔案選單換（側欄、小面板）：交給主視窗，設定改到一半先問，按「放棄」才換（UI-37 ⑧） */
    switchTo(profileId: string): Promise<void>;
    /** 新增：模型複製目前的；授權資料夾、MCP 是空的；不會自動切換（畫面接著呼叫 setCurrent） */
    create(input: ProfileInput): Promise<string>;
    update(update: ProfileUpdate): Promise<void>;
    /** 刪除：它的對話、記憶、附件都刪掉；只剩一個時不行 */
    delete(profileId: string): Promise<void>;
  };
  app: {
    info(): Promise<AppInfo>;
    onAgentStatus(handler: (status: AgentStatus) => void): Unsubscribe;
    restartAgent(): Promise<void>;
    openLogsFolder(): Promise<void>;
    /** 拖進來或選好的檔案的路徑（Electron webUtils；不經過 Main） */
    pathForFile(file: File): string;
    /** 貼上的圖片（截圖這類沒有檔案的）：Main 讀剪貼簿（Electron clipboard）存成 PNG，回傳當附件用的路徑（2026-12-08） */
    pasteImage(): Promise<{ path: string; name: string; size: number }>;
    getSettings(): Promise<AppSettings>;
    /** 設定、個人檔案、提供者改了（不管哪個視窗改的，也包括任務的紅點）：重讀 getSettings、profiles、providers */
    onConfigChanged(handler: () => void): Unsubscribe;
    /** 檔案標籤：用系統預設程式開啟、在資料夾中顯示（只接受白名單內的路徑，03 §2.3） */
    openPath(path: string): Promise<void>;
    showInFolder(path: string): Promise<void>;
    /** 工具產生的圖片（UI-20）右鍵：另存新檔（系統的存檔視窗；回存成的檔名，取消回 null）、複製圖片到剪貼簿；只接受跟 openPath 一樣的路徑 */
    saveCopyAs(path: string): Promise<string | null>;
    copyImage(path: string): Promise<void>;
    /** 回答裡的連結：用預設瀏覽器打開（只接受 http/https，08 §1） */
    openExternal(url: string): Promise<void>;
    /**
     * 回答裡的本機檔案連結：授權資料夾或附件裡的用預設程式開（opened），其他的、執行檔在資料夾中顯示（shown）；
     * reveal：右鍵「在資料夾中顯示」，一律在資料夾中顯示（UI-38 ⑨）
     */
    openLocalLink(path: string, reveal?: boolean): Promise<{ action: 'opened' | 'shown' }>;
    finishOnboarding(): Promise<void>;
    setAppearance(appearance: Appearance): Promise<void>;
    /** 懸浮球的造型（09 §22）：目前用哪個、畫面拿得到的造型和它們的 CSS */
    ballSkins(): Promise<BallSkinsView>;
    /** 輸入框送出的那句是暗號嗎（ballPhraseCandidate 先篩過）：是就切換（解開、換成它，已經是就換回白球），回傳 true、不送給助理 */
    trySkinPhrase(text: string): Promise<boolean>;
    /** 設定頁直接選（'ball'＝白球）：只能選畫面拿得到的造型；所有視窗和系統匣都會換 */
    setBallSkin(skin: BallSkin): Promise<BallSkin>;
    /** 打開自己做的造型包的資料夾（沒有就建一個） */
    openSkinsFolder(): Promise<void>;
    /** 重新讀造型包（不用重開 App）；讀完通知所有視窗 */
    reloadSkins(): Promise<void>;
    /** 這個包的 style.css 檢查不過（範圍檢查在畫面做）：Main 把它當成讀不進來，所有視窗、系統匣一起換（UI-38 ⑬） */
    skinCssBad(r: { pack: string; css: string; reason: string }): Promise<void>;
    onBallSkinsChanged(handler: (view: BallSkinsView) => void): Unsubscribe;
    setMaxSteps(n: number): Promise<void>;
    setLaunchAtLogin(on: boolean): Promise<void>;
    /** 打開主視窗（或叫到最前面）並切到指定的頁面、設定分類，或新增個人檔案；沒給就停在原本那頁（03 §2.3、UI-37 ⑥、UI-38 ④） */
    openMainWindow(to?: Pick<NavigateTo, 'page' | 'cat' | 'newProfile'>): Promise<void>;
    /** Main 要主視窗換頁、換個人檔案或對話（點通知、點跳動的球、從小面板換個人檔案；UI-37 ⑤⑧） */
    onNavigate(handler: (to: NavigateTo) => void): Unsubscribe;
  };
}

/** preload 開放的功能清單（Main 也用這份檢查畫面送來的請求） */
export const RENDERER_FUNCTIONS = [
  'chat.send',
  'chat.stop',
  'chat.respondApproval',
  'chat.verifyLogin',
  'chat.cardDraft',
  'chat.setCardDraft',
  'chat.live',
  'folders.list',
  'folders.own',
  'folders.openOwn',
  'folders.add',
  'folders.pick',
  'folders.remove',
  'threads.list',
  'threads.get',
  'threads.delete',
  'threads.rename',
  'threads.getCurrent',
  'threads.setCurrent',
  'providers.list',
  'providers.save',
  'providers.delete',
  'providers.setModel',
  'providers.test',
  'providers.catalog',
  'mcp.list',
  'mcp.save',
  'mcp.addMany',
  'mcp.usage',
  'mcp.delete',
  'mcp.setEnabled',
  'mcp.setToolPermission',
  'mcp.listTools',
  'mcp.reconnect',
  'mcp.login',
  'mcp.cancelLogin',
  'mcp.logout',
  'memory.get',
  'memory.update',
  'skills.list',
  'skills.get',
  'skills.save',
  'skills.usage',
  'skills.delete',
  'skills.setEnabled',
  'skills.pickImport',
  'tasks.list',
  'tasks.ack',
  'tasks.save',
  'tasks.setPaused',
  'tasks.remove',
  'tasks.runNow',
  'profiles.list',
  'profiles.getCurrent',
  'profiles.setCurrent',
  'profiles.switchTo',
  'profiles.create',
  'profiles.update',
  'profiles.delete',
  'app.info',
  'app.restartAgent',
  'app.openLogsFolder',
  'app.getSettings',
  'app.openPath',
  'app.showInFolder',
  'app.saveCopyAs',
  'app.copyImage',
  'app.pasteImage',
  'app.openExternal',
  'app.openLocalLink',
  'app.finishOnboarding',
  'app.setAppearance',
  'app.setMaxSteps',
  'app.setLaunchAtLogin',
  'app.ballSkins',
  'app.trySkinPhrase',
  'app.setBallSkin',
  'app.openSkinsFolder',
  'app.reloadSkins',
  'app.skinCssBad',
  'app.openMainWindow',
  'ball.press',
  'ball.dragStart',
  'ball.dragEnd',
  'ball.click',
  'ball.getView',
  'ball.menu',
  'ball.dropFiles',
  'panel.ready',
  'panel.closed',
  'panel.requestClose',
  'panel.setState',
] as const;
export type RendererFunction = (typeof RENDERER_FUNCTIONS)[number];

/** IPC 頻道名稱（畫面 ↔ Main） */
export const CHANNELS = {
  invoke: 'app:invoke',
  chatEvent: 'chat:event',
  chatSent: 'chat:sent',
  cardDraft: 'chat:cardDraft',
  agentStatus: 'app:agentStatus',
  currentThread: 'threads:currentChanged',
  mcpStatus: 'mcp:statusChanged',
  configChanged: 'config:changed',
  ballSkin: 'app:ballSkin',
  tasksChanged: 'tasks:changed',
  skillsChanged: 'skills:changed',
  navigate: 'app:navigate',
  ballView: 'ball:view',
  panelOpen: 'panel:open',
  panelFiles: 'panel:files',
} as const;

/** Main → 球的頁面：整份狀態（09 §20：Main 是唯一的來源，頁面只照著畫） */
export interface BallView {
  /** 偷看（躲在左 / 右邊）；null：在原位 */
  peek: 'left' | 'right' | null;
  /** 提醒到點，一直跳 */
  alert: boolean;
  /** 小面板開著 */
  panel: boolean;
  /** 小面板有字還沒送出（球播「打字中」） */
  typing: boolean;
  /** 送出幾次（每送出一次加一，球播「射出」） */
  sent: number;
  /** 出現 / 隱藏：n 變了才重播（從 from 那一邊滾） */
  show: { visible: boolean; from: 'left' | 'right'; n: number };
}
/** Main → 小面板：展開（球在上半部 → up：往下展開；在左半邊 → left：往右展開）或收起；seq 回報時帶回來 */
export interface PanelOpen {
  seq: number;
  open: boolean;
  up: boolean;
  left: boolean;
  instant: boolean;
}

/**
 * Main 要主視窗打開的地方（UI-37 ⑤⑧）：都經過主視窗「改過沒存的先問」，按「繼續編輯」就什麼都不換。
 * page 沒給：停在原本那頁，只換個人檔案、對話（小面板、跳動的球那邊換的）；設定頁改到一半時先叫出主視窗再問
 */
/** 拖到懸浮球上的檔案：路徑、檔名、大小（Main 讀的） */
export interface DroppedFile {
  path: string;
  name: string;
  size: number;
}

/** 設定頁的分類：model 是「助理設定」（2026-12-03 改名，內部名稱沿用）；懸浮球造型併進助理設定，沒有自己的頁 */
export const SETTINGS_CATS = [
  'profile',
  'model',
  'folders',
  'mcp',
  'skills',
  'memory',
  'tasks',
  'providers',
  'general',
] as const;
export type SettingsCat = (typeof SETTINGS_CATS)[number];

export interface NavigateTo {
  page?: 'chat' | 'settings';
  /** 設定頁的分類（沒給：助理設定） */
  cat?: SettingsCat;
  /** 新增個人檔案（改過沒存的先問），建好到個人檔案頁改名（小面板的個人檔案選單，UI-38 ④） */
  newProfile?: boolean;
  /** 先換到這個個人檔案 */
  profileId?: string;
  /** 換到這段對話 */
  threadId?: string;
  /** 任務頁：選好這一筆 */
  taskId?: string;
}

/** 畫面取得介面：不寫死名稱，從產品設定讀 */
export function getApi(): AppApi {
  const api = (globalThis as unknown as Record<string, AppApi | undefined>)[PRODUCT.apiName];
  if (!api) throw new Error('找不到 window.' + PRODUCT.apiName + '，preload 沒有載入');
  return api;
}
