// 懸浮球的位置計算（提案-懸浮球 §1、§6；09 §10 決定 ③）
import { describe, expect, it } from 'vitest';
import {
  defaultCenter,
  homeCenter,
  peekTarget,
  rollSide,
  windowFor,
  BALL_X,
  BALL_Y,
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

  it('記住的位置還在螢幕上就用；那個螢幕拔掉了就回到右下角', () => {
    const other = d(2, 1536, 0);
    expect(homeCenter({ x: 2000, y: 300 }, [main, other], main)).toEqual({ x: 2000, y: 300 });
    expect(homeCenter({ x: 2000, y: 300 }, [main], main)).toEqual(defaultCenter(main));
    expect(homeCenter(undefined, [main], main)).toEqual(defaultCenter(main));
  });

  it('視窗：大小固定（展開小面板也不改），球在固定的位置', () => {
    expect(windowFor({ x: 500, y: 400 })).toEqual({ x: 500 - BALL_X, y: 400 - BALL_Y, width: WIN_W, height: WIN_H });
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
