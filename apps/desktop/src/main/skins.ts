// 懸浮球的造型包（09 §22）：內建的在 apps/desktop/skins（打包後 resources/skins），自己做的放 <userData>/skins，同名的包自己做的優先
// 一個包一個資料夾：pack.json、style.css、每個造型一個子資料夾放固定檔名的 HTML 片段（檔名固定，不會讀到資料夾外面）和系統匣圖示。
// 這裡只檢查、讀檔，不碰 Electron（單元測試直接用）；CSS 的範圍（每條規則都要在包自己的 class 底下）由畫面用瀏覽器解析後再檢查一次
import fs from 'node:fs';
import path from 'node:path';
import {
  BALL_STATES,
  errText,
  type BallSkin,
  type BallSkinDef,
  type BallSkinPackCss,
  type BallSkinsView,
  type BallSwapStyle,
} from '@projecta/shared';
const PARTS = ['body-back', 'accessories', 'face', 'outside', 'swap'] as const;
const SWAPS: readonly BallSwapStyle[] = ['swallow', 'ring', 'flash', 'torii'];
const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const MAX_FILE = 256 * 1024;

/** 讀到的一個造型（畫面要的 BallSkinDef，加上 Main 自己用的暗號雜湊、系統匣圖示的資料夾） */
interface LoadedSkin extends BallSkinDef {
  phrase?: string;
  dir: string;
  builtin: boolean;
}
interface LoadedPack extends BallSkinPackCss {
  dir: string;
  builtin: boolean;
}
export interface SkinLoad {
  packs: LoadedPack[];
  skins: Map<string, LoadedSkin>;
  /** 讀不進來的包（設定頁的造型區顯示，log 也記） */
  problems: { pack: string; reason: string }[];
}

/** HTML 片段：不能有程式、外部連結（CSP 也會擋，這裡先擋掉讓作者知道） */
export function checkHtml(s: string): string | null {
  if (/<\s*(script|iframe|object|embed|link|meta|base|style|foreignObject|form|input|img|image|audio|video)\b/i.test(s))
    return '不能用的標籤';
  if (/\son[a-z]+\s*=/i.test(s)) return '不能用事件屬性（on…）';
  if (/javascript:/i.test(s)) return '不能有 javascript:';
  if (/\b(?:xlink:)?href\s*=\s*(?!["']?#)/i.test(s)) return '連結只能指向片段裡的 #id';
  if (/url\(\s*(?!["']?#)/i.test(s)) return 'url() 只能指向片段裡的 #id';
  return null;
}

/** style.css 的文字檢查（範圍由畫面檢查）：不能載入別的東西 */
export function checkCss(s: string): string | null {
  if (/@import|@font-face|@namespace/i.test(s)) return '不能用 @import、@font-face、@namespace';
  if (/url\(\s*(?!["']?#)/i.test(s)) return 'url() 只能指向 #id';
  if (/expression\s*\(|javascript:/i.test(s)) return '不能有 expression()、javascript:';
  return null;
}

const readSmall = (f: string): string | null => {
  try {
    const st = fs.statSync(f);
    if (!st.isFile()) return null;
    // 跟附件同一種寫法：「名稱」太大（多大），最多多大（全面檢查 08E-48）
    if (st.size > MAX_FILE)
      throw new Error(`「${path.basename(f)}」太大（${Math.ceil(st.size / 1024)} KB），最多 ${MAX_FILE / 1024} KB`);
    return fs.readFileSync(f, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
    // 系統的錯（沒有權限…）是英文：原因寫成中文（全面檢查 02-37）
    if ((e as NodeJS.ErrnoException).code) throw new Error(`讀不到「${path.basename(f)}」`, { cause: e });
    throw e;
  }
};

/** pack.json 的內容：不是 JSON 時原因寫中文（JSON.parse 的錯是英文，全面檢查 02-37） */
const parsePack = (raw: string): Record<string, unknown> => {
  try {
    const j: unknown = JSON.parse(raw);
    if (j && typeof j === 'object' && !Array.isArray(j)) return j as Record<string, unknown>;
  } catch {
    // 下面一起說
  }
  throw new Error('pack.json 的格式不正確（要是 JSON 物件）');
};

/** 讀一個包；有問題丟出錯誤（訊息給人看） */
function readPack(dir: string, builtin: boolean): { pack: LoadedPack; skins: LoadedSkin[] } {
  const id = path.basename(dir);
  if (!NAME.test(id)) throw new Error('資料夾名稱只能用小寫英文、數字、-');
  const raw = readSmall(path.join(dir, 'pack.json'));
  if (raw == null) throw new Error('沒有 pack.json');
  const j = parsePack(raw);
  if (j.format !== 1) throw new Error('pack.json 的 format 要是 1');
  const scope = j.scope;
  const keyframes = j.keyframes;
  if (typeof scope !== 'string' || !NAME.test(scope)) throw new Error('scope 只能用小寫英文、數字、-');
  if (typeof keyframes !== 'string' || !/^[a-z][a-z0-9-]{0,15}-$/.test(keyframes))
    throw new Error('keyframes 要是 - 結尾的前綴（例如 "hx-"）');
  const css = readSmall(path.join(dir, 'style.css')) ?? '';
  const cssBad = checkCss(css);
  if (cssBad) throw new Error('style.css：' + cssBad);
  const defs = j.skins;
  if (!defs || typeof defs !== 'object' || !Object.keys(defs).length) throw new Error('skins 是空的');
  const skins: LoadedSkin[] = [];
  const all = defs as Record<string, Record<string, unknown>>;
  // SVG 的 id 在同一個視窗裡是共用的：要用包的前綴開頭（跟 keyframes 一樣），不然會跟別的包撞
  const idOk = (s: string) =>
    [...s.matchAll(/\bid\s*=\s*["']([^"']*)["']/gi)].every((m) => (m[1] ?? '').startsWith(keyframes));
  for (const [sid, d] of Object.entries(all)) {
    if (!NAME.test(sid) || sid === 'ball') throw new Error(`造型名稱 ${sid} 不能用`);
    // base：沒有的 HTML 片段用同一包另一個造型的（例如只差配色、左右鏡射）；只能一層
    const base = d.base;
    if (base !== undefined && (typeof base !== 'string' || base === sid || !all[base] || all[base].base !== undefined))
      throw new Error(`${sid}：base 要是同一包裡另一個沒有 base 的造型`);
    const cls = d.class;
    if (typeof cls !== 'string' || !cls.split(' ').every((c) => NAME.test(c)) || !cls.split(' ').includes(scope))
      throw new Error(`${sid}：class 要包含 scope（${scope}），只能用小寫英文、數字、-`);
    const swap = (d.swap ?? 'flash') as BallSwapStyle;
    if (!SWAPS.includes(swap)) throw new Error(`${sid}：swap 只能是 ${SWAPS.join('、')}`);
    const phrase = d.phrase;
    if (phrase !== undefined && (typeof phrase !== 'string' || !/^[0-9a-f]{64}$/.test(phrase)))
      throw new Error(`${sid}：phrase 要是 64 個字的 SHA-256（npm run skin:hash）`);
    const name = d.name;
    if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.length > 40))
      throw new Error(`${sid}：name 要是 40 字以內`);
    const sdir = path.join(dir, sid);
    const read = (who: string, f: string) => {
      const s = readSmall(path.join(dir, who, f + '.html'));
      if (s == null) return null;
      const bad = checkHtml(s) ?? (idOk(s) ? null : `id 要用 ${keyframes} 開頭`);
      if (bad) throw new Error(`${who}/${f}.html：${bad}`);
      return s;
    };
    const part = (f: string) => read(sid, f) ?? (typeof base === 'string' ? read(base, f) : null) ?? '';
    const p = Object.fromEntries(PARTS.map((f) => [f, part(f)])) as Record<(typeof PARTS)[number], string>;
    const byState = (pre: string) =>
      Object.fromEntries(BALL_STATES.flatMap((st) => (part(pre + st) ? [[st, part(pre + st)]] : [])));
    skins.push({
      id: sid,
      pack: id,
      cls,
      swap,
      ...(typeof name === 'string' ? { name: name.trim() } : {}),
      parts: {
        bodyBack: p['body-back'],
        accessories: p.accessories,
        face: p.face,
        outside: p.outside,
        swap: p.swap,
        fx: byState('fx-'),
        stateFace: byState('face-'),
        stateBody: byState('body-'),
      },
      ...(typeof phrase === 'string' ? { phrase } : {}),
      dir: sdir,
      builtin,
    });
  }
  return { pack: { id, scope, keyframes, css, dir, builtin }, skins };
}

/** 讀全部的包：內建的先、自己做的後（同一個資料夾名稱，自己做的整包取代內建的）；scope、造型名稱撞到的，後讀的不要 */
export function loadSkins(builtinDir: string, userDir: string | null): SkinLoad {
  const out: SkinLoad = { packs: [], skins: new Map(), problems: [] };
  const list = (root: string | null, builtin: boolean) => {
    if (!root) return [];
    try {
      return fs
        .readdirSync(root, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => ({ dir: path.join(root, e.name), name: e.name, builtin }))
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return [];
    }
  };
  const user = list(userDir, false);
  const builtins = list(builtinDir, true);
  // 同名的：先試自己做的，讀不進來就退回內建的（壞掉的包不會讓內建的跟著不見）
  const groups = [
    ...builtins.map((b) => [...user.filter((u) => u.name === b.name), b]),
    ...user.filter((u) => !builtins.some((b) => b.name === u.name)).map((u) => [u]),
  ];
  for (const tries of groups) {
    for (const { dir, name, builtin } of tries) {
      try {
        const { pack, skins } = readPack(dir, builtin);
        const clash =
          out.packs.find((p) => p.scope === pack.scope)?.id ?? skins.find((s) => out.skins.has(s.id))?.id ?? null;
        if (clash) throw new Error(`跟 ${clash} 撞名（scope 或造型名稱）`);
        out.packs.push(pack);
        for (const s of skins) out.skins.set(s.id, s);
        break;
      } catch (e) {
        out.problems.push({ pack: name, reason: errText(e).slice(0, 200) });
      }
    }
  }
  return out;
}

/**
 * 畫面檢查 style.css 不過的包（每條規則都要在包自己的 class 底下：要用瀏覽器解析 CSS，在畫面檢查後告訴 Main；UI-38 ⑬）：
 * 當成讀不進來——球、系統匣、設定頁都照這個結果（用白球，「讀不進來」那一列寫原因）。記的是那份 CSS，改過重新載入就再檢查一次
 */
export function withCssProblems(load: SkinLoad, bad: ReadonlyMap<string, { css: string; reason: string }>): SkinLoad {
  const isBad = (p: LoadedPack) => bad.get(p.id)?.css === p.css;
  if (!load.packs.some(isBad)) return load;
  return {
    packs: load.packs.filter((p) => !isBad(p)),
    skins: new Map([...load.skins].filter(([, s]) => !load.packs.some((p) => p.id === s.pack && isBad(p)))),
    problems: [
      ...load.problems,
      ...load.packs.filter(isBad).map((p) => ({ pack: p.id, reason: 'style.css：' + bad.get(p.id)!.reason })),
    ],
  };
}

/** 畫面拿得到、設定頁選得到的造型（skinsView 和 app.setBallSkin 同一份條件）；其他的連名字都不給 */
export function pickableSkins(
  load: SkinLoad,
  current: BallSkin,
  st: { unlockedSkins?: readonly string[] },
): LoadedSkin[] {
  const unlocked = st.unlockedSkins ?? [];
  return [...load.skins.values()].filter(
    (s) => s.id === current || unlocked.includes(s.id) || (!s.builtin && !s.phrase),
  );
}

/** 畫面的造型區：拿得到的造型（pickableSkins）、用到的包、讀不進來的包、自己做的包放哪裡。current 不在了（包被拿掉）就當白球 */
export function skinsView(
  load: SkinLoad,
  current: BallSkin,
  st: { unlockedSkins?: readonly string[] },
  folder: string,
): BallSkinsView {
  const skins = pickableSkins(load, current, st);
  const packs = load.packs.filter((p) => skins.some((s) => s.pack === p.id));
  return {
    current: load.skins.has(current) ? current : 'ball',
    // 名字：造型包裡的 name，沒有就用 id（跟出現條件分開，2026-12-03）
    skins: skins.map(({ phrase: _p, dir: _d, builtin, ...def }) => ({
      ...def,
      label: def.name ?? def.id,
      own: !builtin,
    })),
    packs: packs.map(({ dir: _d, builtin: _b, ...css }) => css),
    problems: load.problems,
    folder,
  };
}

/** 打的那句話（雜湊）是哪個造型的（暗號只在造型包的 pack.json，不能自訂，2026-12-03） */
export function skinOfPhrase(load: SkinLoad, hash: string): string | null {
  return [...load.skins.values()].find((s) => s.phrase === hash)?.id ?? null;
}
