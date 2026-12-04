// 懸浮球的角色（09 §22）：白球是預設，其他是造型包裡的造型（Main 決定目前用哪個、通知所有視窗；設定存在 Main）
// 造型包由 Main 讀（src/main/skins.ts），這裡只拿得到解開的；每個包的 CSS 用瀏覽器解析，檢查過每條規則都在包自己的 class 底下才套用
import { useSyncExternalStore } from 'react';
import { getApi, type BallSkin, type BallSkinDef, type BallSkinsView, type BallSwapStyle } from '@projecta/shared';
import { STATES, type BallState } from './ball/fx';

/** 一個造型提供的東西（都是固定的 HTML 字串，不含使用者的內容） */
export interface SkinModule {
  /** 外層加的 class：造型的樣式都用它開頭 */
  cls: string;
  /**
   * 換造型的動畫用哪一種（動作是共用的，在 ball.css；造型只提供 swapFx）：
   * swallow（吸進去、吐出另一個；換進或換出這個造型都用它）、ring（從白球換來時降下來套上、換回白球時飛走）、flash（只閃一下）、
   * torii（鳥居從地面升起、裡面的光蓋住時換好、鳥居沉回去；換進或換出這個造型都用它）
   */
  swap: BallSwapStyle;
  /** 放在 .body 最前面：身體的形狀等 */
  bodyBack: string;
  /** 放在 .body 最後面（每個狀態都有）：光環、髮飾 */
  accessories: string;
  /** 放在 .body 最後面（只有某些狀態，例如平板的螢幕畫面） */
  stateBody: Partial<Record<BallState, string>>;
  /** 放在 .face 裡（每個狀態都有） */
  face: string;
  /** 放在 .face 裡（只有某些狀態） */
  stateFace?: Partial<Record<BallState, string>>;
  /** 放在 .unit 裡、身體後面（不會被身體裁掉） */
  outside?: string;
  /** 每種狀態的特效（取代白球的） */
  fx: Record<BallState, string>;
  /** 切換動畫的特效（swallow：吸東西的那個；ring：會飛的那個，最外層 class 是 fly；torii：鳥居，整層在角色後面升起、沉回去） */
  swapFx: string;
}

/** CSS 規則的最小介面（瀏覽器的 CSSRule；單元測試用假的） */
export interface RuleLike {
  readonly constructor: { name: string };
  readonly selectorText?: string;
  readonly name?: string;
  readonly cssRules?: ArrayLike<RuleLike>;
}

/** 選擇器用最外層的逗號分開（:is(a, b)、[x="a,b"] 裡面的不算） */
export function splitSelectors(sel: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = '';
  let cur = '';
  for (const ch of sel) {
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(' || ch === '[') depth++;
    else if (ch === ')' || ch === ']') depth--;
    else if (ch === ',' && depth === 0) {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/**
 * 包的 CSS 能不能套用：每個選擇器都要有 .<scope>（不會改到白球和別的包），@keyframes 的名字要用包的前綴開頭
 * （名字是全域的，不然會蓋掉白球的動畫）；只能用 @media、@supports。有問題回傳原因
 */
export function checkRules(rules: ArrayLike<RuleLike>, scope: string, keyframes: string): string | null {
  const own = new RegExp('\\.' + scope + '(?![\\w-])');
  for (const r of Array.from(rules)) {
    const kind = r.constructor.name;
    if (kind === 'CSSStyleRule') {
      const bad = splitSelectors(r.selectorText ?? '').find((s) => !own.test(s));
      if (bad !== undefined) return `「${bad}」沒有 .${scope}`;
    } else if (kind === 'CSSKeyframesRule') {
      if (!r.name?.startsWith(keyframes)) return `@keyframes ${r.name} 要用 ${keyframes} 開頭`;
      continue;
    } else if (kind !== 'CSSMediaRule' && kind !== 'CSSSupportsRule') return '不能用 ' + kind;
    const inner = r.cssRules && checkRules(r.cssRules, scope, keyframes);
    if (inner) return inner;
  }
  return null;
}

const STATE_NAMES = Object.keys(STATES) as BallState[];
const toModule = (s: BallSkinDef): SkinModule => {
  const stateFace = Object.fromEntries(
    STATE_NAMES.flatMap((st) => (s.parts.stateFace[st] ? [[st, s.parts.stateFace[st]]] : [])),
  );
  return {
    cls: s.cls,
    swap: s.swap,
    bodyBack: s.parts.bodyBack,
    accessories: s.parts.accessories,
    stateBody: Object.fromEntries(
      STATE_NAMES.flatMap((st) => (s.parts.stateBody[st] ? [[st, s.parts.stateBody[st]]] : [])),
    ),
    face: s.parts.face,
    ...(Object.keys(stateFace).length ? { stateFace } : {}),
    ...(s.parts.outside ? { outside: s.parts.outside } : {}),
    fx: Object.fromEntries(STATE_NAMES.map((st) => [st, s.parts.fx[st] ?? ''])) as Record<BallState, string>,
    swapFx: s.parts.swap,
  };
};

// ---- 這個視窗的造型：Main 給的、CSS 檢查過的；換過的造型留著（換造型的動畫兩邊都要畫） ----
const MODULES = new Map<string, SkinModule>();
/** 每個包目前套用的 CSS（同樣的內容不重做） */
const SHEETS = new Map<string, { css: string; sheet: CSSStyleSheet | null }>();
let current: BallSkin | null = null;
/** 這個視窗 CSS 檢查不過的包（設定頁跟 Main 讀檔的問題一起顯示） */
const CSS_BAD = new Map<string, string>();
/** 最後一份（設定頁用）：problems 加上 CSS 檢查不過的 */
let lastView: BallSkinsView | null = null;
const subs = new Set<() => void>();
let started = false;

function apply(v: BallSkinsView) {
  for (const p of v.packs) {
    if (SHEETS.get(p.id)?.css === p.css) continue;
    const old = SHEETS.get(p.id)?.sheet ?? null;
    let sheet: CSSStyleSheet | null = new CSSStyleSheet();
    try {
      sheet.replaceSync(p.css);
      const bad = checkRules(sheet.cssRules as unknown as ArrayLike<RuleLike>, p.scope, p.keyframes);
      if (bad) throw new Error(bad);
    } catch (e) {
      console.warn(`造型包 ${p.id} 的 style.css 不能用：${(e as Error).message}`);
      CSS_BAD.set(p.id, 'style.css：' + (e as Error).message);
      sheet = null;
    }
    if (sheet) CSS_BAD.delete(p.id);
    // 放在最後面：跟白球的樣式一樣強的規則，造型的蓋得過去
    const rest = document.adoptedStyleSheets.filter((x) => x !== old);
    document.adoptedStyleSheets = sheet ? [...rest, sheet] : rest;
    SHEETS.set(p.id, { css: p.css, sheet });
  }
  for (const s of v.skins) {
    if (SHEETS.get(s.pack)?.sheet) MODULES.set(s.id, toModule(s));
    else MODULES.delete(s.id);
  }
  current = v.current;
  lastView = {
    ...v,
    skins: v.skins.filter((s) => MODULES.has(s.id)),
    problems: [...v.problems, ...[...CSS_BAD].map(([pack, reason]) => ({ pack, reason }))],
  };
  subs.forEach((f) => f());
}

function start() {
  if (started) return;
  started = true;
  const api = getApi();
  let changed = false;
  api.app.onBallSkinsChanged((v) => {
    changed = true;
    apply(v);
  });
  // 訂閱之前就換了的話，以換了的為準
  api.app.ballSkins().then(
    (v) => !changed && apply(v),
    () => {},
  );
}

/** 某個角色的模組；白球、沒有（包被拿掉、CSS 不能用）是 null */
export function skinModule(skin: BallSkin): SkinModule | null {
  return skin === 'ball' ? null : (MODULES.get(skin) ?? null);
}

/** 某個角色外層要加的 class（白球是空的） */
export const skinClass = (skin: BallSkin) => skinModule(skin)?.cls ?? '';

const subscribe = (f: () => void) => {
  start();
  subs.add(f);
  return () => subs.delete(f);
};
const snapshot = () => (current === null ? null : skinModule(current) ? current : 'ball');

/**
 * 目前的角色：一開始問 Main（造型和 CSS 一起拿），之後跟著 Main 的通知切換（出現條件、設定頁、重新載入；所有視窗一起換）。
 * 還沒拿到是 null——懸浮球靠這個分辨「剛打開 App」（直接顯示）和「換了造型」（播切換動畫）。
 * 拿不到的造型當成白球
 */
export function useBallSkin(): BallSkin | null {
  return useSyncExternalStore(subscribe, snapshot);
}

/** 設定頁的造型區（09 §22）：畫面拿得到、CSS 也能用的造型（含名字）、讀不進來的包、造型資料夾；還沒拿到是 null */
export function useBallSkinsView(): BallSkinsView | null {
  return useSyncExternalStore(subscribe, () => lastView);
}
