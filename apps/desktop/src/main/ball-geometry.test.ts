// 懸浮球的位置計算（提案-懸浮球 §1、§6；09 §10 決定 ③）
import { describe, expect, it } from 'vitest';
import {
  defaultCenter,
  homeCenter,
  peekTarget,
  rollSide,
  dragLayout,
  keepOnScreen,
  layoutFor,
  WIN_W,
  WIN_H,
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

  it('拖曳中是只包住球的小視窗，球在正中間；球在螢幕上的位置不變（偷看中拖也不會被裁掉）', () => {
    const p = peekTarget({ x: 1400, y: 500 }, [main]);
    const dl = dragLayout(p.center);
    expect(dl.win.width).toBe(200);
    expect(dl.ball).toEqual({ x: 100, y: 100 });
    expect(dl.win.x + dl.ball.x).toBe(Math.round(p.center.x));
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

  it('視窗：螢幕夠大、球在中間時，900×900、球在正中間', () => {
    const big = d(9, 0, 0, 2560, 1440);
    expect(layoutFor({ x: 1200, y: 700 }, [big])).toEqual({
      win: { x: 1200 - 450, y: 700 - 450, width: WIN_W, height: WIN_H },
      ball: { x: 450, y: 450 },
    });
  });

  it('視窗一定整個在球所在螢幕的工作區裡：球在右下角時視窗貼齊工作區邊，球偏右下（2026-11-30 面板跟球分開）', () => {
    const c = defaultCenter(main);
    const l = layoutFor(c, [main]);
    expect(l.win).toEqual({ x: 1536 - 900, y: 912 - 900, width: 900, height: 900 });
    expect(l.ball).toEqual({ x: c.x - (1536 - 900), y: c.y - (912 - 900) });
  });

  it('螢幕比 900 小（1920×1200 縮放 150% = 1280×800，工作區 752 高）：視窗縮成工作區大小，不伸出去', () => {
    const small = d(3, 0, 0, 1280, 800);
    const c = { x: 1280 - 54, y: 800 - 48 - 54 };
    const l = layoutFor(c, [small]);
    expect(l.win).toEqual({ x: 1280 - 900, y: 0, width: 900, height: 752 });
    expect(l.ball).toEqual({ x: c.x - (1280 - 900), y: c.y });
    // 面板往上展開要的空間（球心以上約 482px）放得下
    expect(l.ball.y).toBeGreaterThan(482);
  });

  it('上下排列的兩個螢幕：球在下面那個螢幕的上緣，視窗不會跨到上面的螢幕', () => {
    const below = d(2, 0, 960, 1536, 960);
    const l = layoutFor({ x: 800, y: 1000 }, [main, below]);
    expect(l.win.y).toBe(960);
    expect(l.win.y + l.win.height).toBeLessThanOrEqual(960 + 912);
    expect(l.ball.y).toBe(40);
  });

  it('偷看（球心在螢幕外一點點）：視窗貼齊螢幕邊，球畫在視窗邊上', () => {
    const p = peekTarget({ x: 1400, y: 500 }, [main]);
    const l = layoutFor(p.center, [main]);
    expect(l.win.x + l.win.width).toBe(1536);
    expect(l.ball.x).toBe(Math.round(p.center.x) - l.win.x);
    expect(l.ball.x).toBeGreaterThan(l.win.width - 30);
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
