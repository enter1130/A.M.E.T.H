// 電腦使用習慣 → 長期記憶（09 §16、提案-電腦使用習慣）：Main、Agent、畫面都用得到的純函式
// 規則來自技術驗證 16（spikes/16-activity/結果.md）

/** 一個視窗用了多久（秒） */
export interface ActivityItem {
  app: string;
  title: string;
  sec: number;
}

/** 一天的統計（userData/activity/<日期>.json） */
export interface ActivityDay {
  /** 2026-11-30 */
  day: string;
  items: ActivityItem[];
  /** 閒置（沒有操作）不算的秒數 */
  idleSec: number;
  /** 被哪條不記錄規則擋掉幾次（調整規則用，不記標題） */
  blocked: Record<string, number>;
  /** 使用者在設定頁「移除」的（程式＋標題）：這天不再記、不送出 */
  removed?: { app: string; title: string }[];
}

/** 設定（settings.json 的 activity；09 §16） */
export interface ActivitySettings {
  /** 從電腦使用習慣學習：預設關閉 */
  enabled: boolean;
  /** 記到哪個個人檔案（在哪個個人檔案打開就是哪個；一次只能一個） */
  profileId: string;
  /** 每天整理的時間：12:00、18:00、21:00 */
  time: string;
  /** 使用者自己加的不記錄關鍵字 */
  keywords: string[];
}
export const ACTIVITY_TIMES = ['12:00', '18:00', '21:00'] as const;
export const ACTIVITY_KEYWORDS_MAX = 50;
export const ACTIVITY_KEYWORD_LEN = 30;

// ---- 不記錄的規則（09 §16 決定 ③）：擋特定程式、無痕視窗、網路銀行；不用 token、password 這類常見英文字 ----

/** 密碼管理器、Windows 的認證視窗（程式名稱，不分大小寫） */
const BLOCK_APPS = [
  '1password',
  'keepass',
  'keepassxc',
  'bitwarden',
  'dashlane',
  'lastpass',
  'enpass',
  'credentialuibroker',
];
/** 無痕視窗、網路銀行（標題） */
const BLOCK_TITLES: [string, RegExp][] = [
  ['無痕視窗', /InPrivate|Incognito|無痕|私密瀏覽|Private Browsing/i],
  ['網路銀行', /網路銀行|網銀|銀行|證券/],
];

/** 內建規則的名稱（設定頁灰色標籤） */
export const BUILTIN_BLOCK_RULES = ['密碼管理器', '無痕視窗', '網路銀行'] as const;

/** 這個視窗要不要擋：回傳擋下它的規則名稱（內建規則或使用者的關鍵字），不擋回傳 null */
export function blockRule(app: string, title: string, keywords: readonly string[] = []): string | null {
  if (BLOCK_APPS.includes(app.toLowerCase())) return '密碼管理器';
  for (const [name, re] of BLOCK_TITLES) if (re.test(title)) return name;
  const hay = `${app}\n${title}`.toLowerCase();
  for (const k of keywords) if (k.trim() && hay.includes(k.trim().toLowerCase())) return k.trim();
  return null;
}

/** 不算使用的系統視窗（程式名稱） */
const SYSTEM_APPS = new Set([
  'lockapp',
  'searchhost',
  'shellexperiencehost',
  'startmenuexperiencehost',
  'textinputhost',
]);
export const isSystemApp = (app: string): boolean => SYSTEM_APPS.has(app.toLowerCase());

/** 不代表使用者在做什麼的視窗（標題）：VS Code 裡 Claude Code 開的指令輸出分頁「PowerShell tool output (sj405y)」（技術驗證 16 第 4 段） */
export const isNoiseTitle = (title: string): boolean => /tool output \(/i.test(title);

// ---- 統計壓小（送給模型前；技術驗證 16 第 3 段的規則） ----

const BROWSERS = new Set(['msedge', 'chrome', 'firefox', 'brave', 'opera']);
const min = (s: number) => Math.round(s / 60);

/** 去掉瀏覽器、VS Code 標題的尾巴（「和其他 8 個頁面 - 公司 - Microsoft Edge」「- Visual Studio Code」），同一頁才合併得起來 */
export function cleanTitle(t: string): string {
  return t
    .replace(/ 和其他 \d+ 個頁面/, '')
    .replace(/ and \d+ more pages?/i, '')
    .replace(/ - [^-]+ - Microsoft Edge$/, '')
    .replace(/ - (Microsoft Edge|Google Chrome|Mozilla Firefox|Visual Studio Code)$/, '')
    .trim();
}

/** 網站名稱：標題最後一段（「… - Google Gemini」「… | TechNews 科技新報」） */
const siteOf = (t: string) => {
  const parts = t.split(/ [-|｜] /);
  return parts.length > 1 ? parts.at(-1)!.trim() : '';
};

/**
 * 一天的統計 → 送給模型的文字（約 1,000 字）：各程式的時間、主要的視窗（2 分鐘以上，最多 top 項），
 * 零碎的瀏覽器分頁依網站合併，其他程式依程式合併
 */
export function compressDay(day: ActivityDay, top = 30): string {
  const merged = new Map<string, number>();
  for (const i of day.items) {
    if (isSystemApp(i.app)) continue;
    const title = cleanTitle(i.title);
    if (!title || isNoiseTitle(title)) continue;
    const k = `${i.app}\t${title}`;
    merged.set(k, (merged.get(k) ?? 0) + i.sec);
  }
  const rows = [...merged]
    .map(([k, sec]) => ({ app: k.split('\t')[0]!, title: k.split('\t')[1]!, sec }))
    .sort((a, b) => b.sec - a.sec);
  const apps = new Map<string, number>();
  for (const r of rows) apps.set(r.app, (apps.get(r.app) ?? 0) + r.sec);
  const appLine = [...apps]
    .sort((a, b) => b[1] - a[1])
    .filter(([, s]) => s >= 60)
    .map(([a, s]) => `${a} ${min(s)} 分`)
    .join('、');
  const big = rows.filter((r) => r.sec >= 120).slice(0, top);
  const rest = new Map<string, { n: number; sec: number }>();
  for (const r of rows) {
    if (big.includes(r)) continue;
    const k = `${r.app}\t${BROWSERS.has(r.app.toLowerCase()) ? siteOf(r.title) : ''}`;
    const v = rest.get(k) ?? { n: 0, sec: 0 };
    rest.set(k, { n: v.n + 1, sec: v.sec + r.sec });
  }
  const lines = [
    ...big.map((r) => `${min(r.sec)} 分｜${r.app}｜${r.title}`),
    ...[...rest]
      .filter(([, v]) => v.sec >= 120)
      .sort((a, b) => b[1].sec - a[1].sec)
      .map(([k, v]) => {
        const [a, site] = k.split('\t');
        return `${min(v.sec)} 分｜${a}｜${site ? `${site}的其他 ${v.n} 頁` : `其他 ${v.n} 個視窗`}`;
      }),
  ];
  return `日期：${day.day}\n各程式：${appLine || '（沒有）'}\n主要的視窗（分鐘｜程式｜視窗標題）：\n${lines.join('\n') || '（沒有）'}`;
}

// ---- 記憶裡程式維護的兩段（09 §16）：只換這兩段，其他內容不動 ----

export const HABITS_HEADING = '電腦使用習慣：';
export const RECENT_HEADING = '最近在做什麼：';
/** 「最近在做什麼」留幾天 */
export const RECENT_DAYS = 3;
/** 「電腦使用習慣」最多幾條 */
export const HABITS_MAX = 5;

/** 讀出記憶裡某一段的條列（沒有這段回傳空陣列）；一段＝標題那一行，到下一個空行或結尾 */
export function readSection(memory: string, heading: string): string[] {
  const lines = memory.split(/\r?\n/);
  const i = lines.findIndex((l) => l.trim() === heading);
  if (i < 0) return [];
  const out: string[] = [];
  for (const l of lines.slice(i + 1)) {
    if (!l.trim()) break;
    out.push(l.replace(/^\s*-\s*/, '').trim());
  }
  return out;
}

/** 換掉記憶裡某一段（沒有就加在最後；items 空的就拿掉這段）；其他內容原樣保留 */
export function writeSection(memory: string, heading: string, items: readonly string[]): string {
  const lines = memory.replace(/\s+$/, '').split(/\r?\n/);
  const i = lines.findIndex((l) => l.trim() === heading);
  let before = lines;
  let after: string[] = [];
  if (i >= 0) {
    let end = i + 1;
    while (end < lines.length && lines[end]!.trim()) end++;
    before = lines.slice(0, i);
    after = lines.slice(end);
  }
  const block = items.length ? [heading, ...items.map((x) => `- ${x}`)] : [];
  const join = (a: string[]) => a.join('\n').replace(/^\s+|\s+$/g, '');
  return [join(before), block.join('\n'), join(after)].filter(Boolean).join('\n\n');
}

/** 「最近在做什麼」加上一天（「11/30：…」），同一天的換掉，只留最近 RECENT_DAYS 天（照日期排） */
export function addRecent(items: readonly string[], day: string, summary: string): string[] {
  const label = `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
  const text = summary.replace(/\s+/g, ' ').trim();
  const others = items.filter((x) => !x.startsWith(`${label}：`));
  const key = (x: string) => {
    const m = /^(\d+)\/(\d+)：/.exec(x);
    return m ? Number(m[1]) * 100 + Number(m[2]) : 0;
  };
  // 跨年：12 月的排在 1 月前面
  const year = (x: string) => (key(x) >= 1200 && Number(day.slice(5, 7)) <= 2 ? -1 : 0);
  return [...others, `${label}：${text}`].sort((a, b) => year(a) - year(b) || key(a) - key(b)).slice(-RECENT_DAYS);
}

/** 設定頁讀到的狀態（activity.get） */
export interface ActivityInfo {
  /** 這台電腦支援嗎（目前只有 Windows） */
  available: boolean;
  /** 沒打開過是 null */
  settings: ActivitySettings | null;
  /** 記到的個人檔案名稱 */
  profileName?: string;
  /** 正在收集（打開了、沒暫停） */
  collecting: boolean;
  /** 暫停到什麼時候 */
  pausedUntil?: number;
  /** 上次整理成功 / 失敗 */
  lastOk?: number;
  lastError?: { at: number; message: string };
}
