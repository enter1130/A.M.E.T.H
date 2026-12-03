// 造型包的 CSS 範圍檢查（09 §22）：瀏覽器解析後的規則，用假的規則物件測
import { describe, expect, it } from 'vitest';
import { checkRules, splitSelectors, type RuleLike } from './ballSkin';

class CSSStyleRule {
  constructor(
    readonly selectorText: string,
    readonly cssRules: RuleLike[] = [],
  ) {}
}
class CSSKeyframesRule {
  constructor(readonly name: string) {}
}
class CSSMediaRule {
  constructor(readonly cssRules: RuleLike[]) {}
}
class CSSFontFaceRule {}

describe('splitSelectors', () => {
  it('只用最外層的逗號分開', () => {
    expect(splitSelectors('.a .b, .c:is(.d, .e), [x="1,2"]')).toEqual(['.a .b', '.c:is(.d, .e)', '[x="1,2"]']);
  });
});

describe('checkRules', () => {
  it('每個選擇器都有包的 class、@keyframes 用前綴開頭：可以', () => {
    const rules = [
      new CSSStyleRule('.halo .bot .body, .hbot.halo .eyes'),
      new CSSStyleRule('.swapbox.a .halo.swapfx .fly'),
      new CSSKeyframesRule('hx-spin'),
      new CSSMediaRule([new CSSStyleRule('.halo .x')]),
    ];
    expect(checkRules(rules, 'halo', 'hx-')).toBeNull();
  });

  it('有一個選擇器沒有包的 class（會改到白球）：不行', () => {
    expect(checkRules([new CSSStyleRule('.halo .a, .bot .body')], 'halo', 'hx-')).toMatch(/\.bot \.body/);
    // .halo-x 不是 .halo
    expect(checkRules([new CSSStyleRule('.halo-x .a')], 'halo', 'hx-')).not.toBeNull();
    expect(checkRules([new CSSMediaRule([new CSSStyleRule('.fb .a')])], 'halo', 'hx-')).not.toBeNull();
  });

  it('@keyframes 沒用前綴（會蓋掉白球的動畫）、其他 @ 規則：不行', () => {
    expect(checkRules([new CSSKeyframesRule('press1')], 'halo', 'hx-')).toMatch(/press1/);
    expect(checkRules([new CSSFontFaceRule()], 'halo', 'hx-')).toMatch(/CSSFontFaceRule/);
  });
});
