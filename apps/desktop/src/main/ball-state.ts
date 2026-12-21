// 懸浮球和小面板的狀態機（09 §20 決定 ①②）：純函式，Main 是唯一的來源
// - step(狀態, 事件) → 新狀態＋要做的事（effects）；ball.ts 只負責照著做（搬視窗、顯示、送訊息、計時），做完再把結果當事件送回來
// - 不用 Electron、不讀時間、不設計時器：要等的事（滾完、滑完、小面板回報、提醒 1 分鐘）都是事件，帶編號，過期的不理
// - 每個事件之後都跑一次 reconcile：照「現在該是什麼樣子」補做（該藏就藏、該出現就出現、該偷看就滑過去），
//   不在各處加判斷（以前補丁互相打架的原因，09 §20 #4 #5 #8）
// - 同一時間只有一件事在搬球：motion 只有一格（滑動、滾進滾出、拖動），換一件之前先停掉上一件
import type { BallView, PanelOpen } from '@projecta/shared';
import {
  homeCenter,
  keepOnScreen,
  panelLayout,
  peekTarget,
  rollSide,
  type Display,
  type Point,
  type Rect,
} from './ball-geometry.js';

type Side = 'left' | 'right';

/** 球的視窗：藏著 / 滾進來中 / 顯示 / 滾出去中 */
type Vis = 'hidden' | 'appearing' | 'shown' | 'vanishing';

/** 正在搬球的那一件事（只有一格） */
type Motion =
  | { kind: 'none' }
  | { kind: 'slide'; to: Point; seq: number }
  | { kind: 'roll'; visible: boolean; seq: number }
  | { kind: 'drag'; from: Point; off: Point };

/** 小面板：收著 / 叫它展開、還沒回報 / 展開（小面板回報過）/ 收起動畫中 */
type PanelPhase = 'closed' | 'opening' | 'open' | 'closing';

export interface BallModel {
  displays: Display[];
  primary: Display;
  /** 球平常的位置（中心） */
  home: Point;
  /** 球現在的位置（中心；滑動中由 Main 每一格回報） */
  at: Point;
  /** 球的頁面載入好了（視窗關掉、頁面當掉就是 false） */
  ballPage: boolean;
  /** 小面板的頁面載入好了 */
  panelPage: boolean;
  vis: Vis;
  /** 系統匣「隱藏懸浮球」（記住） */
  trayHidden: boolean;
  /** 其他 App 全螢幕（不記住） */
  fsHidden: boolean;
  mainOpen: boolean;
  peek: Side | null;
  motion: Motion;
  /** 拖完剛放開：落地動畫播完（settled 帶同一個編號）才再去偷看；0 = 沒有 */
  settling: number;
  panel: PanelPhase;
  /** 這一次展開 / 收起的編號（小面板回報時對得上才算） */
  panelSeq: number;
  /** 剛點開小面板（DOUBLE_CLICK_MS 內）：再點一下不算 */
  justOpened: boolean;
  /** 拖到球上的檔案：小面板回報展開好了才送 */
  pendingFiles: string[];
  typing: boolean;
  sent: number;
  alert: boolean;
  alertSeq: number;
  /** 點跳動的球要不要展開小面板（只有一個提醒、它的對話還在；不然 Main 打開主視窗的任務頁，UI-37 ⑤） */
  alertPanel: boolean;
  /** 到點時球藏著（系統匣隱藏、全螢幕）：出現時補跳；值是 alertPanel（UI-37） */
  alertLater: boolean | null;
  /** 球的頁面說按住了（還沒放開） */
  pressed: boolean;
  /** 出現 / 隱藏第幾次（頁面看到變了才重播動畫） */
  showN: number;
  /** 滑動、滾動、落地用的編號 */
  seq: number;
}

/** 球的頁面要畫的（每次都整份送，頁面重新載入也是送這一份，09 §20 #3） */
export type { BallView };
type PanelOpenMsg = PanelOpen;

export type BallEvent =
  | { t: 'ballLoaded' }
  | { t: 'ballGone' }
  | { t: 'panelLoaded' }
  | { t: 'panelGone' }
  | { t: 'trayHidden'; on: boolean }
  | { t: 'fsHidden'; on: boolean }
  | { t: 'mainOpen'; on: boolean }
  | { t: 'rollDone'; seq: number }
  /** 滑動中每一格的位置 */
  | { t: 'at'; at: Point; seq: number }
  | { t: 'slideDone'; seq: number }
  | { t: 'settled'; seq: number }
  | { t: 'ballDown' }
  | { t: 'ballUp' }
  /** 點一下球（沒拖動） */
  | { t: 'click' }
  /** 開小面板（右鍵選單「新對話」之後） */
  | { t: 'openPanel' }
  | { t: 'dropFiles'; paths: string[] }
  | { t: 'dragStart'; cursor: Point }
  | { t: 'dragMove'; cursor: Point }
  | { t: 'dragEnd' }
  /** 小面板回報：展開好了 / 收起動畫播完 */
  | { t: 'panelReady'; seq: number }
  | { t: 'panelClosed'; seq: number }
  /** 小面板請 Main 收起（Esc、點到別的地方） */
  | { t: 'panelCloseReq' }
  /** 收起：instant 不等動畫 */
  | { t: 'closePanel'; instant: boolean }
  | { t: 'panelInput'; typing?: boolean; sent?: boolean }
  | { t: 'alert'; panel: boolean }
  | { t: 'alertStop' }
  | { t: 'alertTimeout'; seq: number }
  | { t: 'clickGuardEnd' }
  | { t: 'displays'; displays: Display[]; primary: Display };

export type Effect =
  /** 確定球的視窗在（沒有就建立；載入好會送 ballLoaded） */
  | { t: 'ensureBall' }
  /** 確定小面板的視窗在（載入好會送 panelLoaded） */
  | { t: 'ensurePanel' }
  /** 停掉正在搬球的那一件（滑動、滾動、跟著游標） */
  | { t: 'stop' }
  /** 球的視窗立刻搬到這裡（球心） */
  | { t: 'place'; at: Point }
  /** 從現在的位置滑到 to：每一格送 at(seq)，滑完送 slideDone(seq) */
  | { t: 'slide'; to: Point; seq: number }
  /** 出現（先顯示視窗）/ 隱藏：從 side 那一邊滾，球心停在 home；滾完送 rollDone(seq) */
  | { t: 'roll'; home: Point; side: Side; visible: boolean; seq: number }
  /** 滾出去之後藏起視窗 */
  | { t: 'hideBall' }
  /** 把 view(m) 送給球的頁面 */
  | { t: 'view' }
  /** 拖動：開始跟著游標，每一格送 dragMove（停用 stop） */
  | { t: 'follow' }
  /** 小面板：放到這裡並顯示、拿焦點（球是小面板的子視窗，本來就在上面，09 §20） */
  | { t: 'panelShow'; win: Rect }
  | { t: 'panelHide' }
  | { t: 'panelSend'; msg: PanelOpenMsg }
  | { t: 'panelFiles'; paths: string[] }
  | { t: 'saveHome'; home: Point | null }
  | { t: 'saveHidden'; on: boolean }
  /** 點了正在跳的球：切到那個提醒的對話 */
  | { t: 'alertClicked' }
  /** ms 毫秒後把 ev 送回來 */
  | { t: 'after'; ms: number; ev: BallEvent };

/** 球的半徑（點得到的範圍） */
const HIT_R = 32;
/** 提醒到點一直跳多久 */
const ALERT_MS = 60_000;
/** 小面板收起動畫的等待上限（沒回報也要藏起來） */
const CLOSE_WAIT_MS = 600;
/** 拖完放開，落地動畫播完才去偷看 */
const SETTLE_MS = 300;
/** 點開小面板後這段時間內再點不算（點兩下不會開了又收，UI-38 ①）；過了照常（展開沒回報時點球收起，09 §20 #1） */
const DOUBLE_CLICK_MS = 500;

const same = (a: Point, b: Point) => Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5;

export function init(o: {
  displays: Display[];
  primary: Display;
  saved?: Point;
  trayHidden: boolean;
  mainOpen: boolean;
}): { m: BallModel; fx: Effect[] } {
  const home = homeCenter(o.saved, o.displays, o.primary);
  const m: BallModel = {
    displays: o.displays,
    primary: o.primary,
    home,
    at: home,
    ballPage: false,
    panelPage: false,
    vis: 'hidden',
    trayHidden: o.trayHidden,
    fsHidden: false,
    mainOpen: o.mainOpen,
    peek: null,
    motion: { kind: 'none' },
    settling: 0,
    panel: 'closed',
    panelSeq: 0,
    justOpened: false,
    pendingFiles: [],
    typing: false,
    sent: 0,
    alert: false,
    alertSeq: 0,
    alertPanel: true,
    alertLater: null,
    pressed: false,
    showN: 0,
    seq: 0,
  };
  return { m, fx: [{ t: 'ensureBall' }, { t: 'ensurePanel' }] };
}

export const suppressed = (m: BallModel) => m.trayHidden || m.fsHidden;
export const panelVisible = (m: BallModel) => m.panel === 'opening' || m.panel === 'open';

export function view(m: BallModel): BallView {
  return {
    peek: m.peek,
    alert: m.alert,
    panel: panelVisible(m),
    typing: m.typing,
    sent: m.sent,
    show: { visible: m.vis === 'appearing' || m.vis === 'shown', from: rollSide(m.home, m.displays), n: m.showN },
  };
}

/** 游標在這裡時，球的視窗要不要接收滑鼠（Main 每 40 毫秒問一次，技術驗證 22） */
export function interactiveAt(m: BallModel, cursor: Point): boolean {
  if (!m.ballPage || m.vis !== 'shown') return false;
  if (m.pressed || m.motion.kind === 'drag') return true;
  return Math.hypot(cursor.x - m.at.x, cursor.y - m.at.y) <= HIT_R;
}

/** 偷看時球該在哪 */
export const peekAt = (m: BallModel) => peekTarget(m.home, m.displays);

export function step(m0: BallModel, ev: BallEvent): { m: BallModel; fx: Effect[] } {
  const m: BallModel = { ...m0 };
  const fx: Effect[] = [];
  let forceView = false;
  const next = () => ++m.seq;

  const stopMotion = () => {
    if (m.motion.kind !== 'none') fx.push({ t: 'stop' });
    m.motion = { kind: 'none' };
  };
  const clearPanel = () => {
    m.panel = 'closed';
    m.typing = false;
    m.pendingFiles = [];
  };
  const closePanelNow = () => {
    if (m.panel === 'closed') return;
    m.panelSeq++;
    fx.push({ t: 'panelSend', msg: { seq: m.panelSeq, open: false, up: false, left: false, instant: true } });
    fx.push({ t: 'panelHide' });
    clearPanel();
  };
  const closePanelAnimated = () => {
    if (m.panel === 'closed' || m.panel === 'closing') return;
    m.panelSeq++;
    m.panel = 'closing';
    m.pendingFiles = [];
    fx.push({ t: 'panelSend', msg: { seq: m.panelSeq, open: false, up: false, left: false, instant: false } });
    fx.push({ t: 'after', ms: CLOSE_WAIT_MS, ev: { t: 'panelClosed', seq: m.panelSeq } });
  };
  const sendOpen = () => {
    const l = panelLayout(m.home, m.displays);
    fx.push({ t: 'panelSend', msg: { seq: m.panelSeq, open: true, up: l.up, left: l.left, instant: false } });
  };
  /** 展開（收起動畫中也可以：取消收起）；藏著、還沒出現、拖動中不展開 */
  const openPanel = () => {
    if (suppressed(m) || m.vis !== 'shown' || m.motion.kind === 'drag') return;
    if (m.panel === 'opening' || m.panel === 'open') return;
    m.panelSeq++;
    m.panel = 'opening';
    fx.push({ t: 'ensurePanel' }, { t: 'panelShow', win: panelLayout(m.home, m.displays).win });
    // 頁面還沒載入好：載入好（panelLoaded）再送（09 §20 #1）
    if (m.panelPage) sendOpen();
  };
  const flushFiles = () => {
    if (m.panel !== 'open' || !m.pendingFiles.length) return;
    fx.push({ t: 'panelFiles', paths: m.pendingFiles });
    m.pendingFiles = [];
  };

  switch (ev.t) {
    case 'ballLoaded':
      m.ballPage = true;
      m.pressed = false;
      forceView = true;
      break;
    case 'ballGone':
      // 視窗關掉或頁面當掉：當作藏著，reconcile 會重建再滾出來
      m.ballPage = false;
      m.pressed = false;
      stopMotion();
      m.vis = 'hidden';
      m.peek = null;
      m.at = m.home;
      closePanelNow();
      break;
    case 'panelLoaded':
      m.panelPage = true;
      if (m.panel === 'opening') sendOpen();
      else if (m.panel !== 'closed') {
        // 開著卻重新載入了：頁面已經不是展開的樣子，收起來（下次點球再開）
        clearPanel();
        fx.push({ t: 'panelHide' });
      }
      break;
    case 'panelGone':
      // 小面板的視窗關掉或頁面當掉：狀態重設、重建（09 §20 #2）
      m.panelPage = false;
      if (m.panel !== 'closed') {
        clearPanel();
        fx.push({ t: 'panelHide' });
      }
      fx.push({ t: 'ensurePanel' });
      break;
    case 'trayHidden':
      if (m.trayHidden === ev.on) break;
      m.trayHidden = ev.on;
      fx.push({ t: 'saveHidden', on: ev.on });
      break;
    case 'fsHidden':
      // 小面板開著時不因為全螢幕藏起來（09 §10 6c）
      if (ev.on && m.panel !== 'closed') break;
      m.fsHidden = ev.on;
      break;
    case 'mainOpen':
      m.mainOpen = ev.on;
      break;
    case 'rollDone':
      if (m.motion.kind !== 'roll' || m.motion.seq !== ev.seq) break;
      if (m.motion.visible) m.vis = 'shown';
      else {
        m.vis = 'hidden';
        m.at = m.home;
        fx.push({ t: 'hideBall' }, { t: 'place', at: m.home });
      }
      m.motion = { kind: 'none' };
      break;
    case 'at':
      if (m.motion.kind === 'slide' && m.motion.seq === ev.seq) m.at = ev.at;
      break;
    case 'slideDone':
      if (m.motion.kind !== 'slide' || m.motion.seq !== ev.seq) break;
      m.at = m.motion.to;
      m.motion = { kind: 'none' };
      break;
    case 'settled':
      if (m.settling === ev.seq) m.settling = 0;
      break;
    case 'ballDown':
      if (m.ballPage && m.vis === 'shown') m.pressed = true;
      break;
    case 'ballUp':
      m.pressed = false;
      break;
    case 'click':
      if (m.vis !== 'shown') break;
      if (m.alert) {
        m.alert = false;
        m.alertSeq++;
        fx.push({ t: 'alertClicked' });
        if (m.alertPanel) openPanel();
      } else if (panelVisible(m)) {
        if (!m.justOpened) closePanelAnimated();
      } else {
        openPanel();
        if (m.panel === 'opening') {
          m.justOpened = true;
          fx.push({ t: 'after', ms: DOUBLE_CLICK_MS, ev: { t: 'clickGuardEnd' } });
        }
      }
      break;
    case 'clickGuardEnd':
      m.justOpened = false;
      break;
    case 'openPanel':
      openPanel();
      break;
    case 'dropFiles':
      if (!ev.paths.length) break;
      openPanel();
      // 開不了（藏著、拖動中）就不留，免得下次打開才冒出來
      if (panelVisible(m)) m.pendingFiles = [...m.pendingFiles, ...ev.paths];
      flushFiles();
      break;
    case 'dragStart':
      if (!m.ballPage || m.vis !== 'shown' || m.motion.kind === 'drag') break;
      // 小面板開著：直接收起，讓球可以拖；滑到一半：停在現在的位置（at 是最後一格）
      closePanelNow();
      stopMotion();
      m.motion = { kind: 'drag', from: m.at, off: { x: ev.cursor.x - m.at.x, y: ev.cursor.y - m.at.y } };
      m.settling = 0;
      fx.push({ t: 'follow' });
      break;
    case 'dragMove':
      if (m.motion.kind !== 'drag') break;
      // 球整顆留在工作區裡（2026-11-30）
      m.at = keepOnScreen({ x: ev.cursor.x - m.motion.off.x, y: ev.cursor.y - m.motion.off.y }, m.displays);
      fx.push({ t: 'place', at: m.at });
      break;
    case 'dragEnd': {
      if (m.motion.kind !== 'drag') break;
      const from = m.motion.from;
      stopMotion();
      m.pressed = false;
      if (Math.hypot(m.at.x - from.x, m.at.y - from.y) > 3) {
        // 放開停在原地（不吸邊）、記住；主視窗開著就等落地動畫播完再躲到最近的邊
        m.home = m.at;
        m.peek = null;
        fx.push({ t: 'saveHome', home: m.home });
        m.settling = next();
        fx.push({ t: 'after', ms: SETTLE_MS, ev: { t: 'settled', seq: m.settling } });
      }
      break;
    }
    case 'panelReady':
      if (m.panel !== 'opening' || ev.seq !== m.panelSeq) break;
      m.panel = 'open';
      flushFiles();
      break;
    case 'panelClosed':
      if (m.panel !== 'closing' || ev.seq !== m.panelSeq) break;
      clearPanel();
      fx.push({ t: 'panelHide' });
      break;
    case 'panelCloseReq':
      closePanelAnimated();
      break;
    case 'closePanel':
      if (ev.instant) closePanelNow();
      else closePanelAnimated();
      break;
    case 'panelInput':
      if (typeof ev.typing === 'boolean') m.typing = ev.typing && panelVisible(m);
      if (ev.sent) m.sent++;
      break;
    case 'alert':
      if (suppressed(m)) m.alertLater = ev.panel;
      else startAlert(ev.panel);
      break;
    case 'alertStop':
      m.alert = false;
      m.alertLater = null;
      m.alertSeq++;
      break;
    case 'alertTimeout':
      if (ev.seq === m.alertSeq) m.alert = false;
      break;
    case 'displays': {
      m.displays = ev.displays;
      m.primary = ev.primary;
      const home = homeCenter(m.home, m.displays, m.primary);
      if (!same(home, m.home)) {
        m.home = home;
        fx.push({ t: 'saveHome', home: null });
      }
      // 拖動、滑動中：停下來，直接放到該在的位置（09 §20 #8）；滾動照常滾完。
      // 小面板開著就搬到新位置，不收起（打字到一半不會被收掉）
      if (m.motion.kind === 'drag' || m.motion.kind === 'slide') stopMotion();
      m.pressed = false;
      if (m.motion.kind === 'none') {
        m.at = m.peek ? peekAt(m).center : m.home;
        fx.push({ t: 'place', at: m.at });
      }
      if (panelVisible(m)) fx.push({ t: 'panelShow', win: panelLayout(m.home, m.displays).win });
      break;
    }
  }

  reconcile();
  if (forceView || JSON.stringify(view(m)) !== JSON.stringify(view(m0))) fx.push({ t: 'view' });
  return { m, fx };

  /** 提醒：一直跳，直到點球或 1 分鐘 */
  function startAlert(panel: boolean) {
    m.alert = true;
    m.alertPanel = panel;
    m.alertSeq++;
    fx.push({ t: 'after', ms: ALERT_MS, ev: { t: 'alertTimeout', seq: m.alertSeq } });
  }

  /** 照「現在該是什麼樣子」補做 */
  function reconcile() {
    if (suppressed(m)) {
      // 藏著（系統匣、全螢幕）：小面板立刻收起、不跳；球從現在的位置滾出去，滾完回到 home 藏著
      closePanelNow();
      if (m.alert) {
        m.alert = false;
        m.alertSeq++;
      }
      if (m.vis === 'shown' || m.vis === 'appearing') {
        stopMotion();
        m.pressed = false;
        m.peek = null;
        m.settling = 0;
        if (m.ballPage) {
          m.vis = 'vanishing';
          m.showN++;
          const seq = next();
          m.motion = { kind: 'roll', visible: false, seq };
          fx.push({ t: 'roll', home: m.at, side: rollSide(m.home, m.displays), visible: false, seq });
        } else {
          m.vis = 'hidden';
          m.at = m.home;
          fx.push({ t: 'hideBall' });
        }
      }
    } else if (m.vis === 'hidden' || m.vis === 'vanishing') {
      // 該出現：頁面還沒好就先確定視窗在，載入好（ballLoaded）會再走到這裡
      if (!m.ballPage) fx.push({ t: 'ensureBall' });
      else {
        stopMotion();
        m.vis = 'appearing';
        m.showN++;
        m.peek = null;
        m.at = m.home;
        const seq = next();
        m.motion = { kind: 'roll', visible: true, seq };
        fx.push({ t: 'roll', home: m.home, side: rollSide(m.home, m.displays), visible: true, seq });
        // 藏著時到點的提醒：回來就補跳
        if (m.alertLater !== null) {
          startAlert(m.alertLater);
          m.alertLater = null;
        }
      }
    }

    // 偷看：主視窗開著、小面板收著、球停著（沒在滾、沒在拖、剛放開的落地播完）就躲到邊；不然回原位
    if (m.vis === 'shown' && (m.motion.kind === 'none' || m.motion.kind === 'slide')) {
      const want = m.mainOpen && m.panel === 'closed' && !m.settling;
      if (want && !m.peek) {
        const p = peekAt(m);
        m.peek = p.side;
        slideTo(p.center);
      } else if (!want && m.peek) {
        m.peek = null;
        slideTo(m.home);
      }
      // 停著卻不在該在的位置（例如滑到一半被按住、沒拖就放開）：滑過去，不留在半路（09 §20 #5）
      const target = m.peek ? peekAt(m).center : m.home;
      if (m.motion.kind === 'none' && !same(m.at, target)) slideTo(target);
    }
  }

  function slideTo(to: Point) {
    stopMotion();
    const seq = next();
    m.motion = { kind: 'slide', to, seq };
    fx.push({ t: 'slide', to, seq });
  }
}
