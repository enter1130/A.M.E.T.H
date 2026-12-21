// 造型包（09 §22）：內建的包都讀得進來、暗號對得上、沒解開的畫面拿不到；自己做的包的檢查
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ballPhraseHash } from '@projecta/shared';
import { checkCss, checkHtml, loadSkins, skinOfPhrase, skinsView, withCssProblems } from './skins.js';

const BUILTIN = path.resolve(import.meta.dirname, '../../skins');
const tmp: string[] = [];
afterEach(() => tmp.splice(0).forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** 在暫存資料夾做一個包 */
function makePack(root: string, id: string, pack: object, files: Record<string, string> = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify(pack));
  for (const [f, s] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), s);
  }
}
const tmpDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'skins-'));
  tmp.push(d);
  return d;
};

describe('內建的造型包', () => {
  const load = loadSkins(BUILTIN, null);

  it('全部讀得進來；每個都有名字（設定頁顯示用，跟出現條件分開）', () => {
    expect(load.problems).toEqual([]);
    expect([...load.skins.keys()].sort()).toEqual(['halo', 'halo-alt', 'mendako', 'xiaoai']);
    for (const s of load.skins.values()) {
      expect(s.builtin).toBe(true);
      expect(s.name?.trim()).toBeTruthy();
      expect(s.phrase).toMatch(/^[0-9a-f]{64}$/);
      expect(fs.existsSync(path.join(s.dir, 'tray.png'))).toBe(true);
    }
  });

  // 出現條件的原文只在本機的私人檔案（不進 git），沒有就跳過
  const privateFile = path.resolve(import.meta.dirname, '../../../../docs/private/ball-phrases.json');
  it.skipIf(!fs.existsSync(privateFile))('出現條件對得上每個內建造型；只差一個字的不算（原文在私人檔案）', async () => {
    const phrases = JSON.parse(fs.readFileSync(privateFile, 'utf8')) as Record<string, string>;
    expect(Object.keys(phrases).sort()).toEqual(['halo', 'halo-alt', 'mendako', 'xiaoai']);
    for (const [id, phrase] of Object.entries(phrases)) {
      expect(skinOfPhrase(load, await ballPhraseHash(phrase))).toBe(id);
      // 不分大小寫
      expect(skinOfPhrase(load, await ballPhraseHash(phrase.toUpperCase()))).toBe(id);
      expect(skinOfPhrase(load, await ballPhraseHash(phrase.slice(0, -1)))).toBeNull();
    }
  });

  it('畫面只拿得到目前用的、解開的；暗號的雜湊、資料夾不給', () => {
    const none = skinsView(load, 'ball', {}, '/f');
    expect(none).toEqual({ current: 'ball', skins: [], packs: [], problems: [], folder: '/f' });
    const v = skinsView(load, 'halo', { unlockedSkins: ['xiaoai'] }, '');
    expect(v.current).toBe('halo');
    expect(v.skins.map((s) => s.id).sort()).toEqual(['halo', 'xiaoai']);
    expect(v.packs.map((p) => p.id).sort()).toEqual(['halo', 'xiaoai']);
    expect(JSON.stringify(v)).not.toMatch(/phrase|"dir"|builtin/);
    // 包被拿掉的造型當白球
    expect(skinsView(load, 'gone', {}, '').current).toBe('ball');
  });

  it('畫面檢查 style.css 不過的包當成讀不進來：造型不給、目前用的當白球、寫原因；CSS 改過就不算（UI-38 ⑬）', () => {
    const pack = load.packs[0]!;
    const skin = [...load.skins.values()].find((s) => s.pack === pack.id)!.id;
    const bad = withCssProblems(load, new Map([[pack.id, { css: pack.css, reason: '「.x」沒有 .y' }]]));
    expect(bad.skins.has(skin)).toBe(false);
    expect(bad.packs.some((p) => p.id === pack.id)).toBe(false);
    expect(bad.problems).toEqual([{ pack: pack.id, reason: 'style.css：「.x」沒有 .y' }]);
    const v = skinsView(bad, skin, { unlockedSkins: [skin] }, '');
    expect(v.current).toBe('ball');
    expect(v.skins.some((s) => s.id === skin)).toBe(false);
    // 記的是舊的 CSS：改過重新載入就不算
    expect(withCssProblems(load, new Map([[pack.id, { css: 'old', reason: 'x' }]]))).toBe(load);
  });

  it('設定頁的名字：造型包裡的 name（內建的也有），跟出現條件不一樣也沒關係；內建的不算自己做的', () => {
    const v = skinsView(load, 'ball', { unlockedSkins: ['xiaoai', 'halo', 'halo-alt'] }, '');
    for (const s of v.skins) {
      expect(s.label).toBe(load.skins.get(s.id)?.name);
      expect(s.label).not.toBe(s.id);
      expect(s.own).toBe(false);
    }
    // 沒有 name 的用 id
    const bare = loadSkins(BUILTIN, null);
    for (const s of bare.skins.values()) delete s.name;
    expect(skinsView(bare, 'halo', {}, '').skins[0]?.label).toBe('halo');
  });

  it('base：另一個配色只放不一樣的檔案，其他用 base 的；只有某些狀態才有的放 body-<狀態>', () => {
    const a = load.skins.get('halo')!.parts;
    const b = load.skins.get('halo-alt')!.parts;
    expect(Object.keys(a.stateBody).sort()).toEqual(
      ['alert', 'confirm', 'done', 'error', 'idle', 'inhale', 'reject', 'shoot', 'typing', 'work'].sort(),
    );
    expect(b.stateBody).toEqual(a.stateBody);
    expect(b.fx).toEqual(a.fx);
    expect(b.outside).not.toBe(a.outside);
    expect(b.swap).not.toBe(a.swap);
  });
});

describe('自己做的造型包', () => {
  const ok = { format: 1, scope: 'mine', keyframes: 'mn-', skins: { mine: { class: 'mine', swap: 'flash' } } };

  it('沒有暗號的直接拿得到；同名的包取代內建的', () => {
    const user = tmpDir();
    makePack(user, 'mine', ok, { 'style.css': '.mine .body{opacity:.9}', 'mine/face.html': '<i class="x"></i>' });
    makePack(user, 'xiaoai', { ...ok, scope: 'xiaoai', skins: { xiaoai: { class: 'xiaoai', name: '我的造型' } } });
    const load = loadSkins(BUILTIN, user);
    expect(load.problems).toEqual([]);
    expect(load.skins.get('xiaoai')?.builtin).toBe(false);
    expect(load.skins.get('xiaoai')?.name).toBe('我的造型');
    const v = skinsView(load, 'ball', {}, '');
    expect(v.skins.map((s) => s.id).sort()).toEqual(['mine', 'xiaoai']);
    expect(v.skins.find((s) => s.id === 'mine')?.parts.face).toBe('<i class="x"></i>');
    // 自己做的：包裡的名字優先、標成自己做的
    expect(v.skins.find((s) => s.id === 'xiaoai')).toMatchObject({ label: '我的造型', own: true });
    expect(v.skins.find((s) => s.id === 'mine')).toMatchObject({ label: 'mine', own: true });
  });

  it('換造型的動畫可以是 torii（鳥居）；不認得的整包不要', () => {
    const user = tmpDir();
    makePack(user, 'mine', { ...ok, skins: { mine: { class: 'mine', swap: 'torii' } } });
    makePack(user, 'spin', { ...ok, scope: 'spin', skins: { spin: { class: 'spin', swap: 'spin' } } });
    const load = loadSkins(BUILTIN, user);
    expect(load.skins.get('mine')?.swap).toBe('torii');
    expect(load.skins.has('spin')).toBe(false);
    expect(load.problems.map((p) => p.pack)).toContain('spin');
  });

  it('有問題的包不要，原因記下來', () => {
    const user = tmpDir();
    makePack(user, 'a-noscope', { ...ok, skins: { a: { class: 'other' } } });
    makePack(user, 'b-clash', { ...ok, scope: 'halo', skins: { b: { class: 'halo' } } });
    makePack(user, 'c-html', ok, { 'mine/face.html': '<img src="http://x/a.png">' });
    makePack(
      user,
      'd-css',
      { ...ok, scope: 'dd', skins: { d: { class: 'dd' } } },
      { 'style.css': '@import url(x.css);' },
    );
    makePack(user, 'e-phrase', { ...ok, scope: 'ee', skins: { e: { class: 'ee', phrase: '原文不行' } } });
    makePack(user, 'f-ball', { ...ok, scope: 'ff', skins: { ball: { class: 'ff' } } });
    makePack(
      user,
      'g-id',
      { ...ok, scope: 'gg', keyframes: 'gg-', skins: { g: { class: 'gg' } } },
      {
        'g/accessories.html': '<svg><defs><clipPath id="clip"></clipPath></defs></svg>',
      },
    );
    makePack(user, 'h-base', {
      ...ok,
      scope: 'hh',
      skins: { h1: { class: 'hh', base: 'h2' }, h2: { class: 'hh', base: 'h1' } },
    });
    makePack(user, 'i-base', { ...ok, scope: 'ii', skins: { i1: { class: 'ii', base: 'nope' } } });
    makePack(user, 'Bad Name', ok);
    makePack(user, 'j-json', ok);
    fs.writeFileSync(path.join(user, 'j-json', 'pack.json'), '{ format: 1');
    const load = loadSkins(BUILTIN, user);
    expect(load.problems.find((p) => p.pack === 'j-json')?.reason).toBe('pack.json 的格式不正確（要是 JSON 物件）');
    expect(load.problems.map((p) => p.pack).sort()).toEqual([
      'Bad Name',
      'a-noscope',
      'b-clash',
      'c-html',
      'd-css',
      'e-phrase',
      'f-ball',
      'g-id',
      'h-base',
      'i-base',
      'j-json',
    ]);
    expect(load.problems.find((p) => p.pack === 'g-id')?.reason).toMatch(/gg-/);
  });

  it('SVG id 用包的前綴就可以；base 的檔案也要檢查', () => {
    const user = tmpDir();
    makePack(
      user,
      'mine',
      { ...ok, skins: { mine: { class: 'mine' }, alt: { class: 'mine', base: 'mine' } } },
      {
        'mine/accessories.html':
          '<svg><defs><clipPath id="mn-clip"></clipPath></defs><g clip-path="url(#mn-clip)"></g></svg>',
        'alt/outside.html': '<i></i>',
      },
    );
    const load = loadSkins(BUILTIN, user);
    expect(load.problems).toEqual([]);
    expect(load.skins.get('alt')?.parts.accessories).toContain('mn-clip');
    expect(load.skins.get('alt')?.parts.outside).toBe('<i></i>');
  });

  it('跟內建的同名、但讀不進來：內建的照常用，問題記下來', () => {
    const user = tmpDir();
    makePack(
      user,
      'xiaoai',
      { ...ok, scope: 'xiaoai', skins: { xiaoai: { class: 'xiaoai' } } },
      {
        'xiaoai/face.html': '<script>x</script>',
      },
    );
    const load = loadSkins(BUILTIN, user);
    expect(load.skins.get('xiaoai')?.builtin).toBe(true);
    expect(load.problems.map((p) => p.pack)).toEqual(['xiaoai']);
    // 設定頁看得到問題
    expect(skinsView(load, 'ball', {}, '').problems).toEqual(load.problems);
  });

  it('HTML 片段：不能有程式、外部連結', () => {
    expect(checkHtml('<svg><path d="M0 0" clip-path="url(#a)"/><use href="#b"/></svg>')).toBeNull();
    expect(checkHtml('<span style="left:4px;offset-path:path(\'M 0 0 L 1 1\')">♪</span>')).toBeNull();
    expect(checkHtml('<script>x</script>')).not.toBeNull();
    expect(checkHtml('<div onclick="x()"></div>')).not.toBeNull();
    expect(checkHtml('<a href="https://x">x</a>')).not.toBeNull();
    expect(checkHtml('<div style="background:url(https://x/a.png)"></div>')).not.toBeNull();
    expect(checkHtml('<svg><foreignObject></foreignObject></svg>')).not.toBeNull();
  });

  it('CSS：不能載入別的東西', () => {
    expect(checkCss('.a .b{fill:url(#g)}')).toBeNull();
    expect(checkCss('@import "x.css";')).not.toBeNull();
    expect(checkCss('.a{background:url(x.png)}')).not.toBeNull();
    expect(checkCss('@font-face{font-family:x}')).not.toBeNull();
  });
});
