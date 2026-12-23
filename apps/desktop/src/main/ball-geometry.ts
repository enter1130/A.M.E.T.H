// 懸浮球的位置計算（提案-懸浮球 §1、§6 #2 #6；09 §10 決定 ③）：純函式，方便測試
// 座標一律是螢幕座標（DIP）；記住的是「球的中心」

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}
export interface Display {
  id: number;
  bounds: Rect;
  workArea: Rect;
}
export interface Point {
  x: number;
  y: number;
}

/** 球的直徑（桌面上 60px，2026-11-27 使用者決定：80px 太大、48px 太小；animations.html 的 80px 等比例縮小；展開小面板時也是 60px） */
export const BALL = 60;
/**
 * 球的視窗（透明、點穿）：固定 160×140、球心在 (80, 70)，**永遠不改大小**（改透明視窗的大小會閃，09 §18、spikes/19）。
 * 技術驗證 22：球的動畫畫到離球心左 75、右 50、上 65、下 40，這個大小放得下；「出現 / 隱藏」從旁邊滾進來改成 Main 移動視窗（rollOffset）。
 * 偷看、滾進滾出時視窗一部分在螢幕外，Windows 不會推回來（spikes/19 B）；每次移動都用 setBounds 帶固定寬高（只 setPosition 大小會跑掉）
 */
export const BALL_WIN = { width: 160, height: 140 };
export const BALL_IN_WIN = { x: 80, y: 70 };
export function ballWindow(c: Point): Rect {
  return {
    x: Math.round(c.x - BALL_IN_WIN.x),
    y: Math.round(c.y - BALL_IN_WIN.y),
    ...BALL_WIN,
  };
}

/** 滾進來（ball.css 原本的 rollInA，1.3 秒）：Main 照這條曲線移動視窗，畫面只播臉和身體的翻滾（技術驗證 22） */
export const ROLL_MS = 1300;
function bezier(x1: number, y1: number, x2: number, y2: number) {
  const cx = 3 * x1,
    bx = 3 * (x2 - x1) - cx,
    ax = 1 - cx - bx;
  const cy = 3 * y1,
    by = 3 * (y2 - y1) - cy,
    ay = 1 - cy - by;
  return (x: number) => {
    let t = x;
    for (let i = 0; i < 8; i++) {
      const fx = ((ax * t + bx) * t + cx) * t - x;
      const dx = (3 * ax * t + 2 * bx) * t + cx;
      if (Math.abs(fx) < 1e-5 || !dx) break;
      t -= fx / dx;
    }
    return ((ay * t + by) * t + cy) * t;
  };
}
const EASE = bezier(0.25, 0.1, 0.25, 1);
const EASE_OUT = bezier(0, 0, 0.58, 1);
/** rollInA 的關鍵影格：0% 130px →（ease）66.7% -6px →（ease-out）83.3% 3px →（ease）100% 0 */
const ROLL_KEYS: [number, number, (x: number) => number][] = [
  [0, 130, EASE],
  [0.667, -6, EASE_OUT],
  [0.833, 3, EASE],
  [1, 0, EASE],
];
/** 滾進來進度 p（0→1）時，球離 home 多遠（往滾進來的那一邊）；隱藏是倒著走：rollOffset(1 − p) */
export function rollOffset(p: number): number {
  const q = Math.min(1, Math.max(0, p));
  for (let i = 0; i < ROLL_KEYS.length - 1; i++) {
    const [a, va, fn] = ROLL_KEYS[i]!;
    const [b, vb] = ROLL_KEYS[i + 1]!;
    if (q <= b) return va + (vb - va) * fn((q - a) / (b - a));
  }
  return 0;
}

/**
 * 小面板的視窗（09 §18 決定 ③）：透明、固定大小、建好藏著，點球時放到球旁邊。
 * 版面照 UI-05：面板 360×452（panel.css .stack / .pnl），輸入膠囊（44px、離面板底 8px）的中心對齊球心：
 * 面板的右緣在球心（球在左半邊：左緣在球心），面板底邊 = 球心 + 30（往上展開）；往下展開時面板頂邊 = 球心 − 30。
 * 視窗四周多留 PANEL_MARGIN 給陰影和展開時的回彈。
 * up：往下展開（球在面板上面）。照球在螢幕的上下半部決定，那一邊放不下、另一邊放得下就換邊（全面檢查 08G-40：
 * 螢幕矮、縮放比例高時，球在中間附近兩邊只有一邊放得下，原本整個往內推，膠囊不再對著球、球蓋到面板）；
 * 兩邊都放不下才往內推（往內推得少的那一邊）
 */
export const PANEL = { width: 360, height: 452 };
export const PANEL_MARGIN = 40;
export function panelLayout(c: Point, displays: Display[]): { win: Rect; up: boolean; left: boolean } {
  const left = rollSide(c, displays) === 'left';
  // 限制在球所在螢幕的工作區裡（09 §20 #6：螢幕矮時往上展開會伸到上面那台縮放比例不同的螢幕）
  const a = displayOf(c, displays).workArea;
  /** 往下、往上展開時面板頂邊要往內推多少（0 是放得下） */
  const pushDown = Math.max(0, c.y - 30 + PANEL.height - (a.y + a.height));
  const pushUp = Math.max(0, a.y - (c.y + 30 - PANEL.height));
  const half = inUpperHalf(c, displays);
  const up = (half ? pushDown : pushUp) === 0 ? half : (half ? pushUp : pushDown) === 0 ? !half : pushDown < pushUp;
  const sx = clamp(left ? c.x : c.x - PANEL.width, a.x, a.x + a.width - PANEL.width);
  const sy = clamp(up ? c.y - 30 : c.y + 30 - PANEL.height, a.y, a.y + a.height - PANEL.height);
  return {
    win: {
      x: Math.round(sx - PANEL_MARGIN),
      y: Math.round(sy - PANEL_MARGIN),
      width: PANEL.width + PANEL_MARGIN * 2,
      height: PANEL.height + PANEL_MARGIN * 2,
    },
    up,
    left,
  };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/** 第一次出現：工作區右下角，離邊緣 24px */
const MARGIN = 24;
/** 偷看時露出 45% */
const PEEK_SHOW = 0.45;

const inside = (p: Point, r: Rect) => p.x >= r.x && p.x < r.x + r.width && p.y >= r.y && p.y < r.y + r.height;

/** 第一次出現的位置：主螢幕右下角（工作列上方） */
export function defaultCenter(primary: Display): Point {
  const w = primary.workArea;
  return { x: w.x + w.width - MARGIN - BALL / 2, y: w.y + w.height - MARGIN - BALL / 2 };
}

/** 記住的位置還在某個螢幕的工作區裡就用它；那個螢幕不在了（拔掉、改排列）就回到主螢幕右下角 */
export function homeCenter(saved: Point | undefined, displays: Display[], primary: Display): Point {
  // 以前存的位置可能有一部分在螢幕外（拖曳沒限制，2026-11-30 之前）：拉回工作區裡
  if (saved && displays.some((d) => inside(saved, d.workArea))) return keepOnScreen(saved, displays);
  return defaultCenter(primary);
}

/**
 * 球整顆留在工作區裡（拖曳、放開、啟動時）：碰到邊就停住，拖不出去（2026-11-30 使用者回報可以拖到螢幕外看不到的地方）。
 * 用「沒限制前的位置」找螢幕，才拖得到旁邊的螢幕；只有偷看會刻意讓球一半在螢幕外（peekTarget）
 */
export function keepOnScreen(c: Point, displays: Display[]): Point {
  const a = displayOf(c, displays).workArea;
  const r = BALL / 2;
  return { x: clamp(c.x, a.x + r, a.x + a.width - r), y: clamp(c.y, a.y + r, a.y + a.height - r) };
}

/** 球所在的螢幕（中心點落在哪個螢幕；都不在就找最近的） */
function displayOf(c: Point, displays: Display[]): Display {
  const hit = displays.find((d) => inside(c, d.bounds));
  if (hit) return hit;
  const dist = (d: Display) => {
    const b = d.bounds;
    const dx = Math.max(b.x - c.x, 0, c.x - (b.x + b.width));
    const dy = Math.max(b.y - c.y, 0, c.y - (b.y + b.height));
    return dx * dx + dy * dy;
  };
  return [...displays].sort((a, b) => dist(a) - dist(b))[0]!;
}

/**
 * 偷看（§1）：滑到最近的左 / 右螢幕邊緣，露出 45%。
 * 那一邊外面還有別的螢幕（左右排列的相鄰邊）就不能躲，改去另一邊；兩邊都有螢幕時才用最近的那邊
 */
export function peekTarget(c: Point, displays: Display[]): { side: 'left' | 'right'; center: Point } {
  const d = displayOf(c, displays);
  const b = d.bounds;
  const neighbor = (side: 'left' | 'right') =>
    displays.some((o) => {
      if (o.id === d.id) return false;
      const touches = side === 'left' ? o.bounds.x + o.bounds.width === b.x : o.bounds.x === b.x + b.width;
      return touches && c.y >= o.bounds.y && c.y < o.bounds.y + o.bounds.height;
    });
  const nearRight = b.x + b.width - c.x < c.x - b.x;
  let side: 'left' | 'right' = nearRight ? 'right' : 'left';
  const other = side === 'right' ? 'left' : 'right';
  if (neighbor(side) && !neighbor(other)) side = other;
  // 露出 45%：球的中心在螢幕外一點點（30 − 27 px）
  const shown = BALL * PEEK_SHOW;
  const x = side === 'right' ? b.x + b.width - shown + BALL / 2 : b.x + shown - BALL / 2;
  const y = Math.min(Math.max(c.y, b.y + BALL / 2), b.y + b.height - BALL / 2);
  return { side, center: { x, y } };
}

/** 出現 / 隱藏從哪一邊滾：球在螢幕右半就從右邊，左半就從左邊 */
export function rollSide(c: Point, displays: Display[]): 'left' | 'right' {
  const b = displayOf(c, displays).bounds;
  return c.x >= b.x + b.width / 2 ? 'right' : 'left';
}

/** 球在螢幕上半部：小面板先看往下展開放不放得下（右鍵是系統選單，位置由系統決定） */
function inUpperHalf(c: Point, displays: Display[]): boolean {
  const b = displayOf(c, displays).bounds;
  return c.y < b.y + b.height / 2;
}
