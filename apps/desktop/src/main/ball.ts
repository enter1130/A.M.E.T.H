// 懸浮球的視窗（提案-懸浮球 §1、§5、§6；09 §10）
// - 透明、無邊框、不在工作列、screen-saver 層級置頂；平常不搶焦點、點穿
// - 點穿：畫面判斷游標在球上才請 Main 接收滑鼠（spikes/01 驗證過的做法）
// - 隱藏時整個視窗關掉、顯示時重新建立：同一個視窗藏過再出現，會收得到滑鼠移動、卻收不到按下（拖不動），2026-11-27 用真的滑鼠測出來
// - 移動一律 setBounds 帶固定寬高（setPosition 每移一次大 1px，spikes/02-06）
// - 主視窗打開 → 滑到最近的邊緣偷看；關掉 / 縮到工作列 → 跳回原位
import { BrowserWindow, screen } from 'electron';
import { CHANNELS } from '@projecta/shared';
import type { Logger } from '@projecta/shared/node';
import {
  homeCenter,
  dragLayout,
  inUpperHalf,
  keepOnScreen,
  layoutFor,
  peekTarget,
  rollSide,
  type BallLayout,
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
  /** 載入球的頁面（開發時是 Vite 的網址，打包後是 out/renderer/ball.html） */
  load: (win: BrowserWindow) => void;
  /** 點了正在跳的球（提醒到點） */
  onAlertClicked: () => void;
  /** 頁面載入完成（含重新載入）：送目前的狀態過去，跟主視窗一樣；不然畫面停在預設的「助理重新啟動中」 */
  onLoaded: (win: BrowserWindow) => void;
}

const displays = (): Display[] =>
  screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea }));
const primary = (): Display => {
  const p = screen.getPrimaryDisplay();
  return { id: p.id, bounds: p.bounds, workArea: p.workArea };
};

export class Ball {
  win: BrowserWindow | null = null;
  /** 球平常的位置（中心） */
  private home: Point;
  /** 現在畫面上的位置（偷看時在邊緣） */
  private at: Point;
  private peeking: 'left' | 'right' | null = null;
  private mainOpen = false;
  private tween: ReturnType<typeof setInterval> | null = null;
  private drag: {
    timer: ReturnType<typeof setInterval>;
    dx: number;
    dy: number;
    from: Point;
  } | null = null;
  private alertTimer: ReturnType<typeof setTimeout> | null = null;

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
    return this.panel !== null;
  }

  /** 球現在的位置（找它在哪個螢幕） */
  get center(): Point {
    return { ...this.at };
  }

  /** 建立視窗（App 啟動、從系統匣顯示時）；載入好就播「出現」 */
  create(): void {
    if (this.win && !this.win.isDestroyed()) return;
    this.layout = layoutFor(this.at, displays());
    const win = new BrowserWindow({
      ...this.layout.win,
      transparent: true,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      // Windows：工具視窗不會出現在 Alt+Tab（展開小面板時要能打字、取得焦點，一般視窗就會被列進 Alt+Tab，看起來像另一個程式，2026-11-27 使用者回報）
      ...(process.platform === 'win32' ? { type: 'toolbar' } : {}),
      hasShadow: false,
      focusable: false,
      alwaysOnTop: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: {
        preload: this.d.preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true, { forward: true });
    win.webContents.on('will-navigate', (ev) => ev.preventDefault());
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('did-finish-load', () => {
      this.d.onLoaded(win);
      if (!this.suppressed) this.reveal();
    });
    this.d.load(win);
    this.win = win;
  }

  private send(channel: string, payload: unknown): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }

  /** 小面板開著（up：球在螢幕上半部，面板往下展開） */
  private panel: { up: boolean; left: boolean } | null = null;

  /** 視窗放在哪裡、球在視窗裡的哪裡（ball-geometry.ts layoutFor） */
  private layout: BallLayout | null = null;

  /** 球移到 c：視窗有變才移（碰到螢幕邊就不動，改成球在視窗裡移）；球在視窗裡的位置有變才告訴畫面 */
  private place(c: Point): void {
    this.at = c;
    if (!this.win || this.win.isDestroyed()) return;
    const prev = this.layout;
    const next = layoutFor(c, displays());
    this.layout = next;
    const w = next.win;
    if (!prev || prev.win.x !== w.x || prev.win.y !== w.y || prev.win.width !== w.width || prev.win.height !== w.height)
      this.win.setBounds(w);
    if (!prev || prev.ball.x !== next.ball.x || prev.ball.y !== next.ball.y) this.send(CHANNELS.ballAt, next.ball);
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

  // ---- 出現 / 隱藏（系統匣、之後的全螢幕） ----
  /** 顯示：視窗不在（隱藏時關掉了）就重新建立，載入好會自己出現 */
  show(): void {
    if (!this.win || this.win.isDestroyed()) return this.create();
    this.reveal();
  }

  private reveal(): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.d.log.info('懸浮球出現', { wasVisible: this.win.isVisible() }); // 暫時的紀錄（2026-12-01）
    this.win.showInactive();
    this.send(CHANNELS.ballShow, { visible: true, from: rollSide(this.at, displays()) });
    // 主視窗開著：出現後再去邊緣偷看
    if (this.mainOpen) setTimeout(() => this.updatePeek(), 1_400);
  }

  /** 播隱藏動畫；畫面播完呼叫 ball.hidden() 才真的藏起來 */
  hide(): void {
    this.send(CHANNELS.ballShow, { visible: false, from: rollSide(this.at, displays()) });
    // 畫面沒回覆（例如還在載入）也要藏起來
    setTimeout(() => this.hiddenDone(), 2_000);
  }

  hiddenDone(): void {
    // 只隱藏、不關掉視窗：關掉再重新建立，畫面會接不上正在進行的回答（2026-11-30 使用者回報：截圖後小面板跟主視窗脫鉤；
    // 原本 11/27 寫成整個關掉）。出現時 reveal() 直接顯示
    if (this.suppressed && this.win && !this.win.isDestroyed()) {
      this.d.log.info('懸浮球藏起來', { tray: this.hidden, fullscreen: this.fsHidden }); // 暫時的紀錄（2026-12-01）
      this.win.hide();
    }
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

  // ---- 小面板（09 §10 6b）：視窗大小不變（改大小會閃），只取得焦點；偷看中就先回原位 ----
  setPanel(open: boolean): { up: boolean; left: boolean } {
    if (!this.win || this.win.isDestroyed()) return { up: false, left: false };
    if (open) {
      if (this.tween) clearInterval(this.tween);
      this.tween = null;
      // 偷看中：彈回原位再展開（提案 §1）
      if (this.peeking) {
        this.peeking = null;
        this.send(CHANNELS.ballPeek, null);
        this.slide(this.home);
      }
      // 球在螢幕上半部 → 往下展開；在左半邊 → 往右展開（09 §10 6b，2026-11-27）
      this.panel = { up: inUpperHalf(this.home, displays()), left: rollSide(this.home, displays()) === 'left' };
      this.setFocusable(true);
      return this.panel;
    }
    this.panel = null;
    this.setFocusable(false);
    // 收起後：主視窗開著就再躲回邊緣
    this.updatePeek();
    return { up: false, left: false };
  }

  private updatePeek(): void {
    if (this.drag || this.panel) return;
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

  // ---- 點穿、焦點 ----
  setInteractive(on: boolean): void {
    if (!this.win || this.win.isDestroyed()) return;
    // 暫時的紀錄（2026-12-01 查「懸浮球點不到、拖不動」，查到原因就拿掉）
    this.d.log.info('懸浮球點穿', { on, visible: this.win.isVisible() });
    if (on) this.win.setIgnoreMouseEvents(false);
    else this.win.setIgnoreMouseEvents(true, { forward: true });
  }

  setFocusable(on: boolean): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.win.setFocusable(on);
    if (on) this.win.focus();
  }

  // ---- 拖曳：Main 跟著游標移動視窗（游標移出視窗也跟得上）；放開停在原地、記住位置 ----
  dragStart(): void {
    if (!this.win || this.win.isDestroyed()) return;
    if (this.tween) clearInterval(this.tween);
    this.tween = null;
    // 已經在拖（dragStart 被叫了兩次）：先停掉舊的計時器，不然它會一直跟著游標、停不掉（2026-11-27 使用者回報球黏著游標、Main 一直出錯）
    if (this.drag) clearInterval(this.drag.timer);
    const cur = screen.getCursorScreenPoint();
    const from = { ...(this.drag?.from ?? this.at) };
    const dx = cur.x - this.at.x;
    const dy = cur.y - this.at.y;
    // 拖曳中換成只包住球的小視窗（ball-geometry.ts dragLayout）：跨螢幕不偏離游標、偷看中拖也不會被裁掉；換的時候先透明，不會閃
    this.moveHidden(dragLayout(this.at));
    const timer = setInterval(() => {
      // 用這一次自己的距離，不讀 this.drag（拖曳結束後是 null）
      if (this.drag?.timer !== timer) return clearInterval(timer);
      const p = screen.getCursorScreenPoint();
      // 球整顆留在工作區裡，拖不出螢幕（2026-11-30）
      this.dragTo(keepOnScreen({ x: p.x - dx, y: p.y - dy }, displays()));
    }, 16);
    this.drag = { dx, dy, from, timer };
  }

  /**
   * 拖曳中：球在視窗裡的位置不變，只搬視窗（視窗可以暫時伸出螢幕，球不會）。
   * 拖曳中如果也改球在視窗裡的位置，換螢幕時視窗先搬、畫面晚一兩格才移球，球會從反方向閃一下（2026-11-30 使用者回報）
   */
  private dragTo(c: Point): void {
    this.at = c;
    if (!this.win || this.win.isDestroyed()) return;
    const l = this.layout ?? layoutFor(c, displays());
    const win = { x: Math.round(c.x - l.ball.x), y: Math.round(c.y - l.ball.y), width: l.win.width, height: l.win.height };
    this.layout = { win, ball: l.ball };
    this.win.setBounds(win);
  }

  /** 放開後換回一般的視窗（放在工作區裡）：先透明，畫面把球移好（ball.atApplied）才顯示，不會閃 */
  private settle(): void {
    this.moveHidden(layoutFor(this.at, displays()));
  }

  /** 視窗和球在視窗裡的位置一起換：先透明，畫面把球畫好（ball.atApplied）才顯示，不會閃 */
  private moveHidden(next: BallLayout): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.win.setOpacity(0);
    this.hiddenAt = Date.now(); // 暫時的紀錄（2026-12-01 查拖動開始時閃一下）
    if (this.reveal0) clearTimeout(this.reveal0);
    // 畫面沒回覆（例如還在載入）也要顯示回來
    this.reveal0 = setTimeout(() => this.atApplied(true), 300);
    this.layout = next;
    this.win.setBounds(next.win);
    this.send(CHANNELS.ballAt, { ...next.ball, ack: true });
  }
  private reveal0: ReturnType<typeof setTimeout> | null = null;

  /** 畫面已經把球移到新位置：顯示回來 */
  private hiddenAt = 0;
  atApplied(timeout = false): void {
    // 暫時的紀錄（2026-12-01 查拖動開始時閃一下）：透明了多久、是畫面回覆還是等到上限
    if (this.hiddenAt) this.d.log.info('懸浮球換視窗', { ms: Date.now() - this.hiddenAt, timeout, peek: this.peeking ?? '' });
    this.hiddenAt = 0;
    if (this.reveal0) clearTimeout(this.reveal0);
    this.reveal0 = null;
    if (this.win && !this.win.isDestroyed()) this.win.setOpacity(1);
  }

  dragEnd(): { moved: boolean } {
    if (!this.drag) return { moved: false };
    clearInterval(this.drag.timer);
    const moved = Math.hypot(this.at.x - this.drag.from.x, this.at.y - this.drag.from.y) > 3;
    this.drag = null;
    this.settle();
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

  alertClicked(): void {
    this.stopAlert();
    this.d.onAlertClicked();
  }

  // ---- 螢幕變動：球所在的螢幕不在了就回到主螢幕右下角 ----
  private displaysChanged(): void {
    const next = homeCenter(this.home, displays(), primary());
    if (next.x !== this.home.x || next.y !== this.home.y) {
      this.home = next;
      this.d.cfg.setBall({ position: null });
      this.d.log.info('懸浮球所在的螢幕不在了，回到主螢幕');
    }
    this.peeking = null;
    this.place(this.home);
    this.updatePeek();
  }

  /** 自動測試用：把球放到指定的位置（不記住） */
  placeAt(c: Point): void {
    this.home = c;
    this.place(c);
  }

  /** 球的頁面開好時問：偷看哪一邊、是不是在跳 */
  pageState(): { peek: 'left' | 'right' | null; alert: boolean; at: Point } {
    return { peek: this.peeking, alert: this.alertTimer !== null, at: (this.layout ?? layoutFor(this.at, displays())).ball };
  }

  /** 自動測試用：現在的位置、是否偷看 */
  state() {
    return {
      at: { ...this.at },
      home: { ...this.home },
      peeking: this.peeking,
      visible: !!this.win && !this.win.isDestroyed() && this.win.isVisible(),
    };
  }
}
