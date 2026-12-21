import { describe, expect, it } from 'vitest';
import { MAIN_DEFAULT, mainPlace } from './window-place.js';

const primary = { x: 0, y: 0, width: 1920, height: 1040 };
const right = { x: 1920, y: 0, width: 1280, height: 984 };

describe('主視窗的大小、位置（UI-38 ⑪）', () => {
  it('沒存過：預設大小，不給位置（放在主螢幕中間）', () => {
    expect(mainPlace(undefined, [primary])).toEqual({ bounds: MAIN_DEFAULT, maximized: false });
  });

  it('上次的位置還在螢幕上：照原樣', () => {
    const saved = { x: 2000, y: 100, width: 1000, height: 700, maximized: true };
    expect(mainPlace(saved, [primary, right])).toEqual({
      bounds: { x: 2000, y: 100, width: 1000, height: 700 },
      maximized: true,
    });
  });

  it('那個螢幕拔掉了：回到預設，不放大', () => {
    const saved = { x: 2000, y: 100, width: 1000, height: 700, maximized: true };
    expect(mainPlace(saved, [primary])).toEqual({ bounds: MAIN_DEFAULT, maximized: false });
  });

  it('解析度變小：大小不超過工作區，整個視窗放得進去', () => {
    const saved = { x: 1800, y: 100, width: 1400, height: 1000, maximized: false };
    expect(mainPlace(saved, [right]).bounds).toEqual({ x: 1920, y: 0, width: 1280, height: 984 });
  });

  it('存壞的（太小）：回到預設', () => {
    expect(mainPlace({ x: 0, y: 0, width: 10, height: 10, maximized: false }, [primary]).bounds).toEqual(MAIN_DEFAULT);
  });
});
