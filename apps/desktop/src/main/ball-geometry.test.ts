// 懸浮球的位置計算（提案-懸浮球 §1、§6；09 §10 決定 ③）
import { describe, expect, it } from 'vitest';
import {
  defaultCenter,
  homeCenter,
  peekTarget,
  rollSide,
  keepOnScreen,
  ballWindow,
  rollOffset,
  panelLayout,
  BALL_WIN,
  PANEL,
  PANEL_MARGIN,
  type Display,
} from './ball-geometry.js';

const d = (id: number, x: number, y: number, w = 1536, h = 960): Display => ({
  id,
  bounds: { x, y, width: w, height: h },
  workArea: { x, y, width: w, height: h - 48 },
});
const main = d(1, 0, 0);

describe('懸浮球的位置', () => {
  it('第一次：主螢幕右下角，工作列上方、離邊緣 24px', () => {
    expect(defaultCenter(main)).toEqual({ x: 1536 - 24 - 30, y: 912 - 24 - 30 });
  });

  it('拖曳：球整顆留在工作區裡，拖不出螢幕；拖進旁邊的螢幕就換那個螢幕（2026-11-30）', () => {
    expect(keepOnScreen({ x: 1530, y: 500 }, [main])).toEqual({ x: 1536 - 30, y: 500 });
    expect(keepOnScreen({ x: 5, y: 940 }, [main])).toEqual({ x: 30, y: 912 - 30 });
    expect(keepOnScreen({ x: 700, y: 400 }, [main])).toEqual({ x: 700, y: 400 });
    const right = d(2, 1536, 0);
    expect(keepOnScreen({ x: 1540, y: 400 }, [main, right])).toEqual({ x: 1536 + 30, y: 400 });
  });

  it('以前存的位置有一部分在螢幕外：啟動時拉回工作區裡', () => {
    expect(homeCenter({ x: 1530, y: 300 }, [main], main)).toEqual({ x: 1506, y: 300 });
  });

  it('記住的位置還在螢幕上就用；那個螢幕拔掉了就回到右下角', () => {
    const other = d(2, 1536, 0);
    expect(homeCenter({ x: 2000, y: 300 }, [main, other], main)).toEqual({ x: 2000, y: 300 });
    expect(homeCenter({ x: 2000, y: 300 }, [main], main)).toEqual(defaultCenter(main));
    expect(homeCenter(undefined, [main], main)).toEqual(defaultCenter(main));
  });

  it('球的視窗：固定 160×140、球心在 (80, 70)，到哪裡都不改大小（拖動、偷看、跨螢幕都一樣；技術驗證 22）', () => {
    expect(ballWindow({ x: 700, y: 400 })).toEqual({ x: 620, y: 330, width: 160, height: 140 });
    const p = peekTarget({ x: 1400, y: 500 }, [main]);
    const w = ballWindow(p.center);
    expect(w.width).toBe(BALL_WIN.width);
    expect(w.x + 80).toBe(Math.round(p.center.x));
  });

  it('滾進來的曲線照 rollInA：從 130 開始、滾過頭到 -6、彈回 3、停在 0', () => {
    expect(rollOffset(0)).toBe(130);
    expect(rollOffset(0.667)).toBeCloseTo(-6, 5);
    expect(rollOffset(0.833)).toBeCloseTo(3, 5);
    expect(rollOffset(1)).toBe(0);
    // 中間是連續的、單調往前（0～66.7%）
    let prev = 131;
    for (let p = 0; p <= 0.667; p += 0.01) {
      const v = rollOffset(p);
      expect(v).toBeLessThanOrEqual(prev);
      prev = v;
    }
  });

  it('小面板：球在右下 → 往上、往左展開；面板右緣在球心、底邊在球心下 30（膠囊中心對齊球心）', () => {
    const c = defaultCenter(main);
    const l = panelLayout(c, [main]);
    expect(l).toMatchObject({ up: false, left: false });
    expect(l.win.x + PANEL_MARGIN + PANEL.width).toBe(c.x);
    expect(l.win.y + PANEL_MARGIN + PANEL.height).toBe(c.y + 30);
    expect(l.win.width).toBe(PANEL.width + 2 * PANEL_MARGIN);
  });

  it('小面板：球在左上 → 往下、往右展開；面板左緣在球心、頂邊在球心上 30', () => {
    const c = { x: 100, y: 100 };
    const l = panelLayout(c, [main]);
    expect(l).toMatchObject({ up: true, left: true });
    expect(l.win.x + PANEL_MARGIN).toBe(100);
    expect(l.win.y + PANEL_MARGIN).toBe(70);
  });

  it('小面板限制在球所在螢幕的工作區裡（09 §20 #6）：矮螢幕往上展開不會伸到上面那台', () => {
    const laptop = d(1, 0, 0, 1280, 800);
    const above = d(2, 0, -864, 1536, 864);
    const c = { x: 900, y: 420 };
    const l = panelLayout(c, [laptop, above]);
    expect(l.up).toBe(false);
    expect(l.win.y + PANEL_MARGIN).toBe(0);
    expect(l.win.y + PANEL_MARGIN + PANEL.height).toBeLessThanOrEqual(752);
    // 放得下的時候不動（膠囊對齊球心）
    expect(panelLayout({ x: 900, y: 600 }, [laptop, above]).win.y + PANEL_MARGIN).toBe(600 + 30 - PANEL.height);
  });

  it('小面板：照上下半部那一邊放不下、另一邊放得下就換邊，膠囊還是對著球（全面檢查 08G-40）', () => {
    // 1920×1080 開 125%：1536×864，工作區高 816
    const s125 = d(1, 0, 0, 1536, 864);
    // 球在上半部偏中間（螢幕中線 432）：往下放不下（底邊會到 847），往上放得下 → 往上展開、底邊在球心下 30
    const flip = panelLayout({ x: 900, y: 425 }, [s125]);
    expect(flip.up).toBe(false);
    expect(flip.win.y + PANEL_MARGIN + PANEL.height).toBe(455);
    // 兩邊都差一點：往下要推 11、往上要推 17 → 往下、推 11（頂邊 364）
    const tight = panelLayout({ x: 900, y: 405 }, [s125]);
    expect(tight.up).toBe(true);
    expect(tight.win.y + PANEL_MARGIN).toBe(816 - PANEL.height);
    // 兩邊都放得下：照上下半部
    expect(panelLayout({ x: 900, y: 600 }, [s125]).up).toBe(false);
    expect(panelLayout({ x: 900, y: 100 }, [s125]).up).toBe(true);
    // 1366×768 開 150%：911×512，工作區高 464，球在中間兩邊都放不下 → 往內推得少的那一邊
    const s150 = d(1, 0, 0, 911, 512);
    const mid = panelLayout({ x: 600, y: 240 }, [s150]);
    expect(mid.up).toBe(false);
    expect(mid.win.y + PANEL_MARGIN).toBe(0);
  });
});

describe('偷看', () => {
  it('躲到最近的左右邊緣，露出 45%', () => {
    const shown = 60 * 0.45;
    expect(peekTarget({ x: 1400, y: 500 }, [main])).toEqual({
      side: 'right',
      center: { x: 1536 - shown + 30, y: 500 },
    });
    expect(peekTarget({ x: 100, y: 500 }, [main])).toEqual({ side: 'left', center: { x: shown - 30, y: 500 } });
  });

  it('左右排列的兩個螢幕：相鄰的那一邊不能躲，改去另一邊', () => {
    const right = d(2, 1536, 0);
    // 球在主螢幕靠右，但右邊是另一個螢幕 → 躲到左邊
    expect(peekTarget({ x: 1400, y: 500 }, [main, right]).side).toBe('left');
    // 在右邊螢幕靠左 → 躲到右邊
    expect(peekTarget({ x: 1600, y: 500 }, [main, right]).side).toBe('right');
  });

  it('上下排列：左右邊都能躲', () => {
    const top = d(2, 0, -960);
    expect(peekTarget({ x: 1400, y: 500 }, [main, top]).side).toBe('right');
  });

  it('出現 / 隱藏：右半從右邊、左半從左邊', () => {
    expect(rollSide({ x: 1000, y: 10 }, [main])).toBe('right');
    expect(rollSide({ x: 500, y: 10 }, [main])).toBe('left');
  });
});
