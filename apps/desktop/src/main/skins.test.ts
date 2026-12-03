// 造型包（09 §22）：內建的包都讀得進來、暗號對得上、沒解開的畫面拿不到；自己做的包的檢查
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ballPhraseHash } from '@projecta/shared';
import { checkCss, checkHtml, loadSkins, skinOfPhrase, skinsView } from './skins.js';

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

  it('全部讀得進來', () => {
    expect(load.problems).toEqual([]);
    expect([...load.skins.keys()].sort()).toEqual(['halo', 'halo-alt', 'xiaoai']);
    for (const s of load.skins.values()) {
      expect(s.builtin).toBe(true);
      expect(s.name).toBeUndefined();
      expect(s.phrase).toMatch(/^[0-9a-f]{64}$/);
      expect(fs.existsSync(path.join(s.dir, 'tray.png'))).toBe(true);
    }
  });

  it('暗號：阿列夫一是小愛；其他的原文在私人檔案（沒有就只測小愛）', async () => {
    expect(skinOfPhrase(load, await ballPhraseHash('阿列夫一'))).toBe('xiaoai');
    expect(skinOfPhrase(load, await ballPhraseHash('阿列夫'))).toBeNull();
    const privateFile = path.resolve(import.meta.dirname, '../../../../docs/private/ball-phrases.json');
    if (!fs.existsSync(privateFile)) return;
    const phrases = JSON.parse(fs.readFileSync(privateFile, 'utf8')) as Record<string, string>;
    expect(Object.keys(phrases).sort()).toEqual(['halo', 'halo-alt']);
    for (const [id, phrase] of Object.entries(phrases))
      expect(skinOfPhrase(load, await ballPhraseHash(phrase))).toBe(id);
  });

  it('畫面只拿得到目前用的、解開的；暗號的雜湊、資料夾不給', () => {
    const none = skinsView(load, {}, '/f');
    expect(none).toEqual({ current: 'ball', skins: [], packs: [], problems: [], folder: '/f' });
    const v = skinsView(load, { ballSkin: 'halo', unlockedSkins: ['xiaoai'] });
    expect(v.current).toBe('halo');
    expect(v.skins.map((s) => s.id).sort()).toEqual(['halo', 'xiaoai']);
    expect(v.packs.map((p) => p.id).sort()).toEqual(['halo', 'xiaoai']);
    expect(JSON.stringify(v)).not.toMatch(/phrase|"dir"|builtin/);
    // 包被拿掉的造型當白球
    expect(skinsView(load, { ballSkin: 'gone' }).current).toBe('ball');
  });

  it('設定頁的名字：內建的用解開時打的那句（只存在這台電腦），沒有就用 id；內建的不算自己做的', () => {
    const v = skinsView(load, { unlockedSkins: ['xiaoai', 'halo'], skinLabels: { xiaoai: '那句話' } });
    const by = Object.fromEntries(v.skins.map((s) => [s.id, s]));
    expect(by.xiaoai?.label).toBe('那句話');
    expect(by.halo?.label).toBe('halo');
    expect(by.xiaoai?.own).toBe(false);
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
    makePack(user, 'xiaoai', { ...ok, scope: 'xiaoai', skins: { xiaoai: { class: 'xiaoai', name: '我的小愛' } } });
    const load = loadSkins(BUILTIN, user);
    expect(load.problems).toEqual([]);
    expect(load.skins.get('xiaoai')?.builtin).toBe(false);
    expect(load.skins.get('xiaoai')?.name).toBe('我的小愛');
    const v = skinsView(load, { skinLabels: { xiaoai: '那句話' } });
    expect(v.skins.map((s) => s.id).sort()).toEqual(['mine', 'xiaoai']);
    expect(v.skins.find((s) => s.id === 'mine')?.parts.face).toBe('<i class="x"></i>');
    // 自己做的：包裡的名字優先、標成自己做的
    expect(v.skins.find((s) => s.id === 'xiaoai')).toMatchObject({ label: '我的小愛', own: true });
    expect(v.skins.find((s) => s.id === 'mine')).toMatchObject({ label: 'mine', own: true });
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
    const load = loadSkins(BUILTIN, user);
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
    expect(skinsView(load, {}).problems).toEqual(load.problems);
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
