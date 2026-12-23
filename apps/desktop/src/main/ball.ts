// 懸浮球（提案-懸浮球 §1、§5、§6；09 §10、§18、§20）：球和小面板是兩個視窗，狀態全部在 ball-state.ts 的狀態機
// 這裡只照狀態機說的做（搬視窗、顯示、送訊息、計時），做完再把結果當事件送回去（09 §20 決定 ①②）
// - 球的視窗：透明、無邊框、不在工作列、screen-saver 層級置頂、不搶焦點；固定 160×140 永遠不改大小（技術驗證 22）
// - 點穿：預設滑鼠穿過去；Main 每 40 毫秒看游標在不在球上（interactiveAt）才接收滑鼠，不靠畫面通知、不用 forward（技術驗證 22）
// - 不設 backgroundThrottling: false：設了之後視窗藏起再顯示，Chromium 接滑鼠的子視窗會一直藏著，點不到、拖不動（技術驗證 22，
//   11/27 起「用一陣子就點不到」的原因）
// - 球藏起來就關掉視窗、出現時重建：不設 backgroundThrottling: false 時，球的視窗 hide() 再 showInactive()，視窗在、收得到滑鼠，
//   畫面卻沒畫出來（2026-12-01 系統匣隱藏再顯示後球不見，螢幕擷取證實）。重建的頁面載入好（ballLoaded）才滾出來，狀態從 Main 拿
// - 小面板藏起、顯示照常（show() 拿焦點顯示，2026-12-01 使用者開關多次正常）；要保留對話，不能關掉
// - 球的視窗是小面板的子視窗（Electron 的 parent）：Windows 規定子視窗永遠在父視窗前面，球一定浮在輸入膠囊前面。
//   兩個都是置頂視窗時 Windows 不保證誰在前面：一開始打字小面板就被排到球前面（2026-12-02 每 0.3 秒量視窗順序證實），
//   原本只在展開時 moveTop() 一次擋不住。父視窗藏起來子視窗不會跟著藏；父視窗關掉時子視窗會一起關掉
// - 小面板的視窗：透明、固定大小（面板四周留 40px 給陰影和展開的回彈），收著時藏起來，展開時放到球旁邊顯示、拿焦點；對話在這個視窗，球藏起來不影響正在進行的回答
// - 移動一律 setBounds 帶固定寬高（setPosition 會讓大小跑掉，spikes/02-06、22）
import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, Menu, screen } from 'electron';
import { CHANNELS, errText, type DroppedFile, type NavigateTo } from '@projecta/shared';
import type { Logger } from '@projecta/shared/node';
import { ballWindow, PANEL, PANEL_MARGIN, rollOffset, ROLL_MS, type Display, type Point } from './ball-geometry.js';
import {
  init,
  interactiveAt,
  panelVisible,
  step,
  suppressed,
  view,
  type BallEvent,
  type BallModel,
  type Effect,
} from './ball-state.js';
import type { ConfigStore } from './store/config.js';
import { secureWebPreferences } from './window-security.js';

const SLIDE_MS = 420;
const HIT_MS = 40;
const FRAME_MS = 16;

interface BallDeps {
  cfg: ConfigStore;
  log: Logger;
  /** 載入頁面（開發時是 Vite 的網址，打包後是 out/renderer/ball.html、panel.html） */
  load: (win: BrowserWindow, page: 'ball' | 'panel') => void;
  /** 點了正在跳的球（提醒到點）：到跳的時候決定好的地方（UI-37 ⑤；page 是 chat：小面板已經展開，只換個人檔案和對話） */
  onAlertClicked: (to: NavigateTo) => void;
  /** 小面板收起了（對話停在卡片等你、沒人在看就發通知，UI-37 ②） */
  onPanelHidden: () => void;
  /** 頁面載入完成（含重新載入）：送 Agent 的狀態過去，跟主視窗一樣 */
  onLoaded: (win: BrowserWindow) => void;
  /** 右鍵選單：打開主視窗（沒給頁面：停在原本那頁，跟系統匣一樣，UI-37 ⑥；設定） */
  openMain: (page?: 'settings') => void;
  /** 右鍵選單「新對話」：切到新對話（接著展開小面板） */
  newChat: () => Promise<unknown> | unknown;
  /** 右鍵選單「暫停通知 / 恢復通知（剩 N 分）」：跟系統匣同一項（Notifier.menuItem，全面檢查） */
  pauseItem: () => { label: string; click: () => void };
}

/** 拖到球上的檔案給小面板：檔名、大小（附件清單顯示用；讀不到大小是 0） */
const dropped = (p: string): DroppedFile => {
  let size = 0;
  try {
    size = fs.statSync(p).size;
  } catch {
    // 讀不到：送出時 Main 會再檢查一次，說原因
  }
  return { path: p, name: path.basename(p), size };
};

const displays = (): Display[] =>
  screen.getAllDisplays().map((d) => ({ id: d.id, bounds: d.bounds, workArea: d.workArea }));
const primary = (): Display => {
  const p = screen.getPrimaryDisplay();
  return { id: p.id, bounds: p.bounds, workArea: p.workArea };
};

export class Ball {
  win: BrowserWindow | null = null;
  panelWin: BrowserWindow | null = null;
  private m: BallModel;
  /** 正在搬球的計時器（滑動、滾動、跟著游標，只有一個；狀態機的 motion 也只有一格） */
  private mover: ReturnType<typeof setInterval> | null = null;
  /** 球的視窗現在的位置（球心） */
  private cur: Point;
  private interactive = false;
  private quitting = false;
  /** 正在跳的球點了到哪裡（alert 時給的） */
  private alertTo: NavigateTo = {};
  /** 建立時要做的（create() 才做） */
  private pending: Effect[] | null;

  constructor(private readonly d: BallDeps) {
    const s = d.cfg.getSettings();
    const r = init({
      displays: displays(),
      primary: primary(),
      saved: s.ballPosition,
      trayHidden: s.ballHidden === true,
      mainOpen: false,
    });
    this.m = r.m;
    this.cur = r.m.at;
    this.pending = r.fx;
    const changed = () => this.refreshDisplays();
    screen.on('display-added', changed);
    screen.on('display-removed', changed);
    screen.on('display-metrics-changed', changed);
    app.on('before-quit', () => (this.quitting = true));
    setInterval(() => this.hitTest(), HIT_MS);
  }

  /** 建立兩個視窗（App 啟動時）；載入好球就滾出來 */
  create(): void {
    if (!this.pending) return;
    const fx = this.pending;
    this.pending = null;
    this.run(fx);
  }

  /** 狀態機走一步，照著做 */
  private dispatch(ev: BallEvent): void {
    if (this.quitting) return;
    const was = panelVisible(this.m);
    const r = step(this.m, ev);
    this.m = r.m;
    this.run(r.fx);
    if (was && !panelVisible(this.m)) this.d.onPanelHidden();
  }

  private later(ms: number, ev: BallEvent): void {
    setTimeout(() => this.dispatch(ev), ms);
  }

  private run(fx: Effect[]): void {
    for (const e of fx) {
      try {
        this.do(e);
      } catch (err) {
        this.d.log.warn('懸浮球執行失敗', {
          effect: e.t,
          message: errText(err).slice(0, 200),
        });
      }
    }
  }

  private alive(w: BrowserWindow | null): w is BrowserWindow {
    return !!w && !w.isDestroyed();
  }

  private do(e: Effect): void {
    switch (e.t) {
      case 'ensureBall':
        return this.ensureBall();
      case 'ensurePanel':
        return this.ensurePanel();
      case 'stop':
        return this.stopMover();
      case 'place':
        return this.place(e.at);
      case 'slide': {
        this.stopMover();
        const from = { ...this.cur };
        const t0 = Date.now();
        this.mover = setInterval(() => {
          const t = Math.min(1, (Date.now() - t0) / SLIDE_MS);
          const k = 1 - Math.pow(1 - t, 3);
          const at = { x: from.x + (e.to.x - from.x) * k, y: from.y + (e.to.y - from.y) * k };
          this.place(at);
          if (t >= 1) {
            this.stopMover();
            this.dispatch({ t: 'slideDone', seq: e.seq });
          } else this.dispatch({ t: 'at', at, seq: e.seq });
        }, FRAME_MS);
        return;
      }
      case 'roll': {
        // Main 照 rollInA 的曲線移動視窗，畫面只播臉和身體的翻滾（技術驗證 22）；隱藏是倒著走
        this.stopMover();
        const dir = e.side === 'right' ? 1 : -1;
        const at = (p: number) => ({ x: e.home.x + dir * rollOffset(e.visible ? p : 1 - p), y: e.home.y });
        this.place(at(0));
        if (e.visible && this.alive(this.win)) this.win.showInactive();
        const t0 = Date.now();
        this.mover = setInterval(() => {
          const p = Math.min(1, (Date.now() - t0) / ROLL_MS);
          this.place(at(p));
          if (p >= 1) {
            this.stopMover();
            this.dispatch({ t: 'rollDone', seq: e.seq });
          }
        }, FRAME_MS);
        return;
      }
      case 'hideBall': {
        // 關掉視窗（見檔頭）；馬上告訴狀態機頁面不在了，要出現時重建
        const w = this.win;
        this.win = null;
        this.interactive = false;
        if (this.alive(w)) w.destroy();
        this.dispatch({ t: 'ballGone' });
        return;
      }
      case 'view':
        if (this.alive(this.win)) this.win.webContents.send(CHANNELS.ballView, view(this.m));
        return;
      case 'follow':
        this.stopMover();
        this.mover = setInterval(
          () => this.dispatch({ t: 'dragMove', cursor: screen.getCursorScreenPoint() }),
          FRAME_MS,
        );
        return;
      case 'panelShow': {
        const pw = this.panelWin;
        if (!this.alive(pw)) return;
        pw.setBounds(e.win);
        // 最上層會被 App 以外的動作拿掉，拿掉後不會自己恢復：展開時再設一次（技術驗證 114）。
        // App 不在前景時 Windows 會擋掉這次設定，所以建立視窗時就要設好（ensurePanel，技術驗證 115）
        pw.setAlwaysOnTop(true, 'screen-saver');
        if (!pw.isVisible()) pw.show();
        pw.focus();
        return;
      }
      case 'panelHide':
        if (this.alive(this.panelWin)) this.panelWin.hide();
        return;
      case 'panelSend':
        if (this.alive(this.panelWin)) this.panelWin.webContents.send(CHANNELS.panelOpen, e.msg);
        return;
      case 'panelFiles':
        if (this.alive(this.panelWin)) this.panelWin.webContents.send(CHANNELS.panelFiles, e.paths.map(dropped));
        return;
      case 'saveHome':
        this.d.cfg.setBall({ position: e.home });
        if (!e.home) this.d.log.info('懸浮球所在的螢幕不在了，回到主螢幕');
        return;
      case 'saveHidden':
        this.d.cfg.setBall({ hidden: e.on });
        return;
      case 'alertClicked':
        this.d.onAlertClicked(this.alertTo);
        return;
      case 'after':
        this.later(e.ms, e.ev);
        return;
    }
  }

  private stopMover(): void {
    if (this.mover) clearInterval(this.mover);
    this.mover = null;
  }

  /** 球移到 c：只搬視窗，大小不變 */
  private place(c: Point): void {
    this.cur = c;
    if (this.alive(this.win)) this.win.setBounds(ballWindow(c));
  }

  private ensureBall(): void {
    if (this.alive(this.win) || this.quitting) return;
    // 小面板的視窗要先在：球是它的子視窗（見檔頭）
    this.ensurePanel();
    const win = new BrowserWindow({
      ...ballWindow(this.m.at),
      ...(this.alive(this.panelWin) ? { parent: this.panelWin } : {}),
      transparent: true,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      // Windows：工具視窗不會出現在 Alt+Tab
      ...(process.platform === 'win32' ? { type: 'toolbar' as const } : {}),
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      focusable: false,
      backgroundColor: '#00000000',
      webPreferences: secureWebPreferences(),
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.setIgnoreMouseEvents(true);
    this.interactive = false;
    this.cur = this.m.at;
    win.webContents.on('did-finish-load', () => {
      this.d.onLoaded(win);
      this.dispatch({ t: 'ballLoaded' });
    });
    // 頁面當掉：關掉這個視窗，狀態機重設、重建（09 §20）。
    // 視窗被關掉本身不重建：球的視窗沒有邊框、不在工作列，只有 App 結束時才會被關；app.exit() 不會先送 before-quit，
    // 關掉就重建的話 App 會一直結束不了（2026-12-01 自動測試卡住）
    win.webContents.on('render-process-gone', () => {
      this.d.log.warn('懸浮球的頁面當掉了，重建');
      if (!win.isDestroyed()) win.destroy();
      this.dispatch({ t: 'ballGone' });
    });
    win.on('closed', () => {
      if (this.win === win) this.win = null;
    });
    this.win = win;
    this.d.load(win, 'ball');
  }

  /** 小面板的視窗：透明（面板的圓角、陰影、展開的伸縮動畫都在頁面裡畫）；收著時藏起來；可以取得焦點（要打字） */
  private ensurePanel(): void {
    if (this.alive(this.panelWin) || this.quitting) return;
    const win = new BrowserWindow({
      x: 0,
      y: 0,
      width: PANEL.width + PANEL_MARGIN * 2,
      height: PANEL.height + PANEL_MARGIN * 2,
      transparent: true,
      frame: false,
      resizable: false,
      skipTaskbar: true,
      ...(process.platform === 'win32' ? { type: 'toolbar' as const } : {}),
      hasShadow: false,
      alwaysOnTop: true,
      show: false,
      focusable: true,
      backgroundColor: '#00000000',
      webPreferences: secureWebPreferences(),
    });
    win.setAlwaysOnTop(true, 'screen-saver');
    win.webContents.on('did-finish-load', () => {
      this.d.onLoaded(win);
      this.dispatch({ t: 'panelLoaded' });
    });
    // 頁面當掉：關掉這個視窗、重建；視窗被關掉本身不重建（同球的視窗）
    win.webContents.on('render-process-gone', () => {
      this.d.log.warn('小面板的頁面當掉了，重建');
      // 球是它的子視窗，會一起被關掉：小面板先重建，球再跟著重建（新的小面板當父視窗）
      const ball = this.win;
      if (!win.isDestroyed()) win.destroy();
      this.dispatch({ t: 'panelGone' });
      if (ball && ball.isDestroyed()) {
        if (this.win === ball) this.win = null;
        this.interactive = false;
        this.dispatch({ t: 'ballGone' });
      }
    });
    win.on('closed', () => {
      if (this.panelWin === win) this.panelWin = null;
    });
    this.panelWin = win;
    this.d.load(win, 'panel');
  }

  // ---- 點穿：游標在球上才接收滑鼠（Main 判斷，技術驗證 22） ----
  private hitTest(): void {
    if (!this.alive(this.win)) return;
    this.setInteractive(interactiveAt(this.m, screen.getCursorScreenPoint()));
  }
  private setInteractive(on: boolean): void {
    if (on === this.interactive || !this.alive(this.win)) return;
    this.interactive = on;
    this.win.setIgnoreMouseEvents(!on);
  }

  // ---- 頁面送來的（index.ts 的 handlers） ----
  press(down: boolean): void {
    this.dispatch({ t: down ? 'ballDown' : 'ballUp' });
    if (down) this.setInteractive(true);
  }
  dragStart(): void {
    this.dispatch({ t: 'dragStart', cursor: screen.getCursorScreenPoint() });
  }
  dragEnd(): void {
    this.dispatch({ t: 'dragEnd' });
  }
  click(): void {
    this.dispatch({ t: 'click' });
  }
  getView() {
    return view(this.m);
  }
  dropFiles(paths: string[]): void {
    this.dispatch({ t: 'dropFiles', paths });
  }
  panelReady(seq: number): void {
    this.dispatch({ t: 'panelReady', seq });
  }
  panelClosed(seq: number): void {
    this.dispatch({ t: 'panelClosed', seq });
  }
  panelRequestClose(): void {
    this.dispatch({ t: 'panelCloseReq' });
  }
  panelInput(s: { typing?: boolean; sent?: boolean }): void {
    this.dispatch({ t: 'panelInput', ...s });
  }

  /** 右鍵選單（09 §18 決定 ②）：系統的選單 */
  menu(): void {
    if (!this.alive(this.win)) return;
    Menu.buildFromTemplate([
      { label: '打開主頁面', click: () => this.d.openMain() },
      {
        label: '新對話',
        click: () =>
          void Promise.resolve(this.d.newChat()).then(
            () => this.dispatch({ t: 'openPanel' }),
            () => this.dispatch({ t: 'openPanel' }),
          ),
      },
      this.d.pauseItem(),
      { label: '設定', click: () => this.d.openMain('settings') },
    ]).popup({ window: this.win });
  }

  // ---- Main 其他地方用的 ----
  /** 系統匣「隱藏懸浮球」（設定，重開還記得） */
  get hidden(): boolean {
    return this.m.trayHidden;
  }
  setHidden(hidden: boolean): void {
    this.dispatch({ t: 'trayHidden', on: hidden });
  }
  /** 其他 App 全螢幕：藏起來 / 離開時滾回來（小面板開著時不藏，09 §10 6c） */
  setFsHidden(on: boolean): void {
    if (on !== this.m.fsHidden) this.dispatch({ t: 'fsHidden', on });
  }
  /** 主視窗開著：偷看 */
  setMainOpen(open: boolean): void {
    if (open !== this.m.mainOpen) this.dispatch({ t: 'mainOpen', on: open });
  }
  /** 球現在的位置（找它在哪個螢幕） */
  get center(): Point {
    return { ...this.m.at };
  }
  /** 提醒到點：一直跳，直到點球、點通知或 1 分鐘（提案 §4）；to：點球到哪裡（對話：展開小面板） */
  alert(to: NavigateTo): void {
    this.alertTo = to;
    this.dispatch({ t: 'alert', panel: to.page === 'chat' });
  }
  /** 停止跳動：點了提醒的通知（UI-37 ⑤） */
  stopAlert(): void {
    this.dispatch({ t: 'alertStop' });
  }
  closePanel(instant = false): void {
    this.dispatch({ t: 'closePanel', instant });
  }
  /** 螢幕設定變了（接上 / 拔掉螢幕、改解析度或縮放）：重讀螢幕，球和小面板放到該在的位置 */
  refreshDisplays(): void {
    this.dispatch({ t: 'displays', displays: displays(), primary: primary() });
  }
  /** 自動測試用：現在的狀態 */
  state() {
    const m = this.m;
    return {
      at: { ...m.at },
      home: { ...m.home },
      peeking: m.peek,
      visible: this.alive(this.win) && this.win.isVisible() && m.vis !== 'hidden',
      vis: m.vis,
      panel: panelVisible(m),
      panelPhase: m.panel,
      suppressed: suppressed(m),
      interactive: this.interactive,
    };
  }
}
