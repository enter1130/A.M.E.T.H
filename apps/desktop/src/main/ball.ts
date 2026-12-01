// 懸浮球（提案-懸浮球 §1、§5、§6；09 §10、§18）：球和小面板是兩個視窗
// - 球的視窗：透明、無邊框、不在工作列、screen-saver 層級置頂、不搶焦點、點穿（畫面判斷游標在球上才接收滑鼠，spikes/01）；
//   固定 360×200 永遠不改大小（改透明視窗的大小會閃，09 §18、spikes/19）
// - 小面板的視窗：不透明、固定大小（剛好是面板），建好藏著，點球時放到球旁邊再顯示（不改大小；透明視窗在 App 裡時好時壞，2026-12-01 改成不透明）；對話在這個視窗，所以球藏起來、重建都不影響正在進行的回答
// - 球藏起來時整個視窗關掉、出現時重新建立：同一個點穿的視窗藏過再出現，會收得到滑鼠移動、卻收不到按下（拖不動、點不到），
//   2026-11-27 用真的滑鼠測出來；11/30 為了對話不脫鉤改成只藏，12/01 又點不到，小面板分出去後改回關掉
// - 移動一律 setBounds 帶固定寬高（setPosition 每移一次大 1px，spikes/02-06）
// - 主視窗打開 → 滑到最近的邊緣偷看；關掉 / 縮到工作列 → 跳回原位
import { BrowserWindow, Menu, nativeTheme, screen } from 'electron';
import { CHANNELS, type BallPanelState, type PanelOpen } from '@projecta/shared';
import type { Logger } from '@projecta/shared/node';
import {
  ballWindow,
  homeCenter,
  keepOnScreen,
  panelLayout,
  peekTarget,
  rollSide,
  type Display,
  type Point,
} from './ball-geometry.js';
import type { ConfigStore } from './store/config.js';

const SLIDE_MS = 420;
const ALERT_MS = 60_000;

export interface BallDeps {
  cfg: ConfigStore;
  log: Logger;
  preload: string;
  /** 載入頁面（開發時是 Vite 的網址，打包後是 out/renderer/ball.html、panel.html） */
  load: (win: BrowserWindow, page: 'ball' | 'panel') => void;
  /** 點了正在跳的球（提醒到點） */
  onAlertClicked: () => void;
  /** 頁面載入完成（含重新載入）：送目前的狀態過去，跟主視窗一樣；不然畫面停在預設的「助理重新啟動中」 */
  onLoaded: (win: BrowserWindow) => void;
  /** 右鍵選單：打開主視窗（對話 / 設定） */
  openMain: (page: 'chat' | 'settings') => void;
  /** 右鍵選單「新對話」：切到新對話（接著展開小面板） */
  newChat: () => Promise<unknown> | unknown;
}

/** 小面板視窗的底色（跟 panel.css .pnl 一樣：淺色 --surface、深色 #232325） */
const panelBg = () => (nativeTheme.shouldUseDarkColors ? '#232325' : '#ffffff');

const displays = (): Display[] =>
  screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea }));
const primary = (): Display => {
  const p = screen.getPrimaryDisplay();
  return { id: p.id, bounds: p.bounds, workArea: p.workArea };
};

const common = (preload: string) =>
  ({
    transparent: true,
    frame: false,
    resizable: false,
    skipTaskbar: true,
    // Windows：工具視窗不會出現在 Alt+Tab（小面板要能打字、取得焦點，一般視窗就會被列進 Alt+Tab，看起來像另一個程式，2026-11-27 使用者回報）
    ...(process.platform === 'win32' ? { type: 'toolbar' } : {}),
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      preload,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  }) as const;

export class Ball {
  /** 球的視窗（藏起來時關掉） */
  win: BrowserWindow | null = null;
  /** 小面板的視窗（一直在，藏著） */
  panelWin: BrowserWindow | null = null;
  /** 球平常的位置（中心） */
  private home: Point;
  /** 現在畫面上的位置（偷看時在邊緣） */
  private at: Point;
  private peeking: 'left' | 'right' | null = null;
  private mainOpen = false;
  private tween: ReturnType<typeof setInterval> | null = null;
  private drag: { timer: ReturnType<typeof setInterval>; from: Point } | null = null;
  private alertTimer: ReturnType<typeof setTimeout> | null = null;
  /** 小面板的狀態（球播「打字中」「射出」） */
  private panel: BallPanelState = { open: false, typing: false, sent: 0 };

  constructor(private readonly d: BallDeps) {
    this.home = homeCenter(d.cfg.getSettings().ballPosition, displays(), primary());
    this.at = this.home;
    screen.on('display-removed', () => this.displaysChanged());
    screen.on('display-metrics-changed', () => this.displaysChanged());
  }

  /** 系統匣「隱藏懸浮球」（設定，重開還記得） */
  get hidden(): boolean {
    return this.d.cfg.getSettings().ballHidden === true;
  }

  /** 其他 App 全螢幕，暫時藏起來（09 §10 6c；不記住） */
  private fsHidden = false;

  /** 現在該不該藏著：系統匣隱藏，或其他 App 全螢幕 */
  private get suppressed(): boolean {
    return this.hidden || this.fsHidden;
  }

  /** 其他 App 全螢幕 → 播隱藏動畫藏起來；離開 → 滾回來（提案 §4；系統匣隱藏中就不出現） */
  setFsHidden(on: boolean): void {
    if (on === this.fsHidden) return;
    this.fsHidden = on;
    if (on) this.hide();
    else if (!this.hidden) this.show();
  }

  /** 小面板開著（開著時不因為全螢幕藏起來，09 §10 6c） */
  get panelOpen(): boolean {
    return this.panel.open;
  }

  /** 球現在的位置（找它在哪個螢幕） */
  get center(): Point {
    return { ...this.at };
  }

  /** 建立球的視窗（App 啟動、出現時）；載入好就播「出現」。小面板的視窗第一次一起建好 */
  create(): void {
    this.createPanel();
    if (this.win && !this.win.isDestroyed()) return;
    const win = new BrowserWindow({ ...common(this.d.preload), ...ballWindow(this.at), focusable: false });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true, { forward: true });
    win.webContents.on('will-navigate', (ev) => ev.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('did-finish-load', () => {
      this.d.onLoaded(win);
      if (!this.suppressed) this.reveal();
    });
    this.d.load(win, 'ball');
    this.win = win;
  }

  /**
   * 小面板的視窗：**不透明**、大小剛好是面板，圓角和陰影交給 Windows；建好藏著，展開時 show、收起時 hide；可以取得焦點（要打字）。
   * 原本是透明視窗（面板畫在一大塊透明區域裡），在 App 裡時好時壞：Windows 和 Electron 都說開著、螢幕上卻什麼都沒有
   * （2026-12-01 使用者回報兩次，用 Electron 的螢幕擷取證實；藏著再顯示、一直顯示著都會發生，驗證程式重現不出來、原因不明）
   * → 換掉透明這一層（技術驗證 19 第 3、4 段）。懸浮球照舊是透明視窗，疊在輸入膠囊那一端
   */
  private createPanel(): void {
    if (this.panelWin && !this.panelWin.isDestroyed()) return;
    const l = panelLayout(this.home, displays());
    const win = new BrowserWindow({
      ...l.win,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      ...(process.platform === 'win32' ? { type: 'toolbar' as const } : {}),
      hasShadow: true,
      alwaysOnTop: true,
      show: false,
      focusable: true,
      backgroundColor: panelBg(),
      webPreferences: {
        preload: this.d.preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.on('will-navigate', (ev) => ev.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('did-finish-load', () => this.d.onLoaded(win));
    // 淺色 / 深色換了：視窗的底色跟著換（頁面還沒畫好前、視窗邊緣看得到）
    const onTheme = () => !win.isDestroyed() && win.setBackgroundColor(panelBg());
    nativeTheme.on('updated', onTheme);
    win.on('closed', () => nativeTheme.off('updated', onTheme));
    this.d.load(win, 'panel');
    this.panelWin = win;
  }

  private send(channel: string, payload: unknown): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }
  private sendPanel(channel: string, payload: unknown): void {
    if (this.panelWin && !this.panelWin.isDestroyed()) this.panelWin.webContents.send(channel, payload);
  }
  private setPanelState(p: Partial<BallPanelState>): void {
    this.panel = { ...this.panel, ...p };
    this.send(CHANNELS.ballPanel, this.panel);
  }

  /** 球移到 c：只搬視窗，大小不變 */
  private place(c: Point): void {
    this.at = c;
    if (this.win && !this.win.isDestroyed()) this.win.setBounds(ballWindow(c));
  }

  /** 平滑移動（偷看、回原位） */
  private slide(to: Point, done?: () => void): void {
    if (this.tween) clearInterval(this.tween);
    const from = this.at;
    const t0 = Date.now();
    this.tween = setInterval(() => {
      const t = Math.min(1, (Date.now() - t0) / SLIDE_MS);
      const e = 1 - Math.pow(1 - t, 3);
      this.place({ x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e });
      if (t >= 1) {
        clearInterval(this.tween!);
        this.tween = null;
        done?.();
      }
    }, 16);
  }

  // ---- 出現 / 隱藏（系統匣、全螢幕） ----
  /** 顯示：球的視窗不在（藏起來時關掉了）就重新建立，載入好會自己出現 */
  show(): void {
    if (!this.win || this.win.isDestroyed()) return this.create();
    this.reveal();
  }

  private reveal(): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.place(this.at);
    this.win.showInactive();
    this.send(CHANNELS.ballShow, { visible: true, from: rollSide(this.at, displays()) });
    // 主視窗開著：出現後再去邊緣偷看
    if (this.mainOpen) setTimeout(() => this.updatePeek(), 1_400);
  }

  /** 播隱藏動畫；畫面播完呼叫 ball.hidden() 才真的關掉。小面板開著就直接收起 */
  hide(): void {
    this.closePanel(true);
    this.send(CHANNELS.ballShow, { visible: false, from: rollSide(this.at, displays()) });
    // 畫面沒回覆（例如還在載入）也要藏起來
    setTimeout(() => this.hiddenDone(), 2_000);
  }

  hiddenDone(): void {
    if (!this.suppressed || !this.win || this.win.isDestroyed()) return;
    if (this.drag) this.dragEnd();
    this.win.destroy();
    this.win = null;
  }

  setHidden(hidden: boolean): void {
    this.d.cfg.setBall({ hidden });
    if (hidden) this.hide();
    // 其他 App 全螢幕中：先不出現，離開全螢幕時才滾回來
    else if (!this.fsHidden) this.show();
  }

  // ---- 偷看（§1） ----
  setMainOpen(open: boolean): void {
    if (this.mainOpen === open) return;
    this.mainOpen = open;
    this.updatePeek();
  }

  private updatePeek(): void {
    if (this.drag || this.panel.open) return;
    if (this.mainOpen && !this.peeking) {
      const p = peekTarget(this.home, displays());
      this.peeking = p.side;
      this.send(CHANNELS.ballPeek, p.side);
      this.slide(p.center);
    } else if (!this.mainOpen && this.peeking) {
      this.peeking = null;
      this.send(CHANNELS.ballPeek, null);
      this.slide(this.home);
    }
  }

  // ---- 小面板（09 §18 決定 ③④）：放到球旁邊、取消點穿、拿焦點（視窗一直顯示著，見 createPanel）；偷看中就先回原位 ----
  togglePanel(): void {
    if (this.panel.open) this.closePanel();
    else this.openPanel();
  }

  openPanel(): void {
    if (this.panel.open || !this.win || this.win.isDestroyed()) return;
    this.createPanel();
    const pw = this.panelWin!;
    if (this.tween) clearInterval(this.tween);
    this.tween = null;
    // 偷看中：彈回原位再展開（提案 §1）
    if (this.peeking) {
      this.peeking = null;
      this.send(CHANNELS.ballPeek, null);
      this.slide(this.home);
    }
    const l = panelLayout(this.home, displays());
    pw.setBounds(l.win);
    pw.show();
    pw.focus();
    // 球浮在面板的輸入膠囊前面（UI-05）
    this.win.moveTop();
    const o: PanelOpen = { open: true, up: l.up, left: l.left };
    this.sendPanel(CHANNELS.panelOpen, o);
    this.setPanelState({ open: true });
  }

  /** 收起：面板播收起動畫，播完呼叫 panel.closed()；instant：不等動畫（開始拖、球藏起來） */
  closePanel(instant = false): void {
    if (!this.panel.open) return;
    this.sendPanel(CHANNELS.panelOpen, { open: false, up: false, left: false, instant });
    if (instant) this.panelClosed();
  }

  /** 面板的收起動畫播完（或不播）：藏起面板視窗；主視窗開著就再躲回邊緣 */
  panelClosed(): void {
    if (this.panelWin && !this.panelWin.isDestroyed()) this.panelWin.hide();
    if (!this.panel.open) return;
    this.setPanelState({ open: false, typing: false });
    this.updatePeek();
  }

  /** 面板輸入中 / 送出：轉給球（球播「打字中」「射出」） */
  panelInput(s: { typing?: boolean; sent?: boolean }): void {
    this.setPanelState({
      ...(typeof s.typing === 'boolean' ? { typing: s.typing } : {}),
      ...(s.sent ? { sent: this.panel.sent + 1 } : {}),
    });
  }

  /** 檔案拖到球上：展開面板、放進附件（6b 決定 ②） */
  dropFiles(paths: string[]): void {
    this.openPanel();
    this.sendPanel(CHANNELS.panelFiles, paths);
  }

  // ---- 右鍵選單（09 §18 決定 ②）：系統的選單 ----
  menu(): void {
    if (!this.win || this.win.isDestroyed()) return;
    Menu.buildFromTemplate([
      { label: '開啟主頁面', click: () => this.d.openMain('chat') },
      {
        label: '新對話',
        click: () =>
          void Promise.resolve(this.d.newChat()).then(
            () => this.openPanel(),
            () => this.openPanel(),
          ),
      },
      { label: '設定', click: () => this.d.openMain('settings') },
    ]).popup({ window: this.win });
  }

  // ---- 點穿 ----
  setInteractive(on: boolean): void {
    if (!this.win || this.win.isDestroyed()) return;
    if (on) this.win.setIgnoreMouseEvents(false);
    else this.win.setIgnoreMouseEvents(true, { forward: true });
  }

  // ---- 拖曳：Main 跟著游標搬球的視窗（游標移出視窗也跟得上），大小不變；放開停在原地、記住位置 ----
  dragStart(): void {
    if (!this.win || this.win.isDestroyed()) return;
    if (this.tween) clearInterval(this.tween);
    this.tween = null;
    // 小面板開著：直接收起，讓球可以拖
    this.closePanel(true);
    // 已經在拖（dragStart 被叫了兩次）：先停掉舊的計時器，不然它會一直跟著游標、停不掉（2026-11-27 使用者回報球黏著游標、Main 一直出錯）
    if (this.drag) clearInterval(this.drag.timer);
    const cur = screen.getCursorScreenPoint();
    const from = { ...(this.drag?.from ?? this.at) };
    const dx = cur.x - this.at.x;
    const dy = cur.y - this.at.y;
    const timer = setInterval(() => {
      // 用這一次自己的距離，不讀 this.drag（拖曳結束後是 null）
      if (this.drag?.timer !== timer) return clearInterval(timer);
      const p = screen.getCursorScreenPoint();
      // 球整顆留在工作區裡，拖不出螢幕（2026-11-30）
      this.place(keepOnScreen({ x: p.x - dx, y: p.y - dy }, displays()));
    }, 16);
    this.drag = { from, timer };
  }

  dragEnd(): { moved: boolean } {
    if (!this.drag) return { moved: false };
    clearInterval(this.drag.timer);
    const moved = Math.hypot(this.at.x - this.drag.from.x, this.at.y - this.drag.from.y) > 3;
    this.drag = null;
    if (moved) {
      // 放開停在原地（不吸邊），記住；主視窗開著就從新位置再躲到最近的邊（animations.html 偷看的說明）
      this.home = { ...this.at };
      this.d.cfg.setBall({ position: this.home });
      if (this.peeking) {
        this.peeking = null;
        this.send(CHANNELS.ballPeek, null);
        setTimeout(() => this.updatePeek(), 300);
      }
    }
    return { moved };
  }

  // ---- 提醒到點：一直跳，直到點球或 1 分鐘（提案 §4） ----
  alert(): void {
    if (this.suppressed) return;
    this.send(CHANNELS.ballAlert, true);
    if (this.alertTimer) clearTimeout(this.alertTimer);
    this.alertTimer = setTimeout(() => this.stopAlert(), ALERT_MS);
  }

  stopAlert(): void {
    if (this.alertTimer) clearTimeout(this.alertTimer);
    this.alertTimer = null;
    this.send(CHANNELS.ballAlert, false);
  }

  /** 點了正在跳的球：停下來、切到那個提醒的對話、展開小面板 */
  alertClicked(): void {
    this.stopAlert();
    this.d.onAlertClicked();
    this.openPanel();
  }

  // ---- 螢幕變動：球所在的螢幕不在了就回到主螢幕右下角 ----
  private displaysChanged(): void {
    const next = homeCenter(this.home, displays(), primary());
    if (next.x !== this.home.x || next.y !== this.home.y) {
      this.home = next;
      this.d.cfg.setBall({ position: null });
      this.d.log.info('懸浮球所在的螢幕不在了，回到主螢幕');
    }
    this.closePanel(true);
    this.peeking = null;
    this.place(this.home);
    this.updatePeek();
  }

  /** 自動測試用：把球放到指定的位置（不記住） */
  placeAt(c: Point): void {
    this.home = c;
    this.place(c);
  }

  /** 球的頁面開好時問：偷看哪一邊、是不是在跳、面板開著沒 */
  pageState(): { peek: 'left' | 'right' | null; alert: boolean; panel: boolean } {
    return { peek: this.peeking, alert: this.alertTimer !== null, panel: this.panel.open };
  }

  /** 自動測試用：現在的位置、是否偷看 */
  state() {
    return {
      at: { ...this.at },
      home: { ...this.home },
      peeking: this.peeking,
      visible: !!this.win && !this.win.isDestroyed() && this.win.isVisible(),
      panel: this.panel.open,
    };
  }
}
