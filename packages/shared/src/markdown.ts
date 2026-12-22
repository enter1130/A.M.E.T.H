// 回答的 Markdown 顯示前處理（10 §6.3）：打開數學（$…$）後，價格的 $ 不能被當成公式
// 做法同常見的開源聊天介面：$ 後面緊接數字（$100）、大寫幣別代碼後面的 $（NT$、US$）先跳脫成 \$
// 程式碼區塊（```）和行內程式碼（`…`）裡的不動

/** 把價格用的 $ 跳脫，讓 remark-math 不會把「$100 到 $200」中間那段當成公式 */
export function protectCurrency(md: string): string {
  // 依程式碼區塊、行內程式碼切開，只處理一般文字
  return md
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
    .map((seg, i) =>
      i % 2 === 1
        ? seg
        : seg
            // NT$、US$、HK$ 這類幣別（前面不是字母，避免動到公式裡的變數）
            .replace(/(^|[^A-Za-z\\])([A-Z]{1,3})\$/g, '$1$2\\$')
            // $ 後面緊接數字：$100、$1,250.50（$$ 公式區塊不動）
            .replace(/(^|[^\\$])\$(?=\d)/g, '$1\\$'),
    )
    .join('');
}

/**
 * 連結直接寫 Windows 路徑（`[檔名](C:\…\_exports\a.xlsx)`，2026-11-30 rba 的回答）：
 * Markdown 會把 `\_` 當成跳脫（路徑變成 `_exports`），網址裡的反斜線也會被編碼，連結就壞了。
 * 顯示前改成 `file:///C:/…`（正斜線、角括號包住，空白也可以）；程式碼區塊和行內程式碼不動
 */
export function protectWindowsLinks(md: string): string {
  return md
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
    .map((seg, i) =>
      i % 2 === 1
        ? seg
        : seg.replace(
            /\]\(\s*<?([a-zA-Z]:[\\/][^)>\n]*?)>?\s*\)/g,
            (_m, p: string) => `](<file:///${p.replace(/%/g, '%25').replace(/#/g, '%23').replace(/\\/g, '/')}>)`,
          ),
    )
    .join('');
}

/**
 * 回答裡的連結：只有 http/https 可以用預設瀏覽器打開（08 §1、10 §6.3）
 * file:、javascript:、自訂協定一律不開；回傳正規化後的網址，不能開時回傳 null
 */
export function webLink(href: unknown): string | null {
  if (typeof href !== 'string') return null;
  try {
    const u = new URL(href.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : null;
  } catch {
    return null;
  }
}

/**
 * 回答裡的本機檔案連結（2026-11-30）：`file:///C:/…` 或 `C:\…`、`C:/…` → Windows 路徑；不是本機檔案回傳 null。
 * 點了由 Main 決定：授權資料夾或附件裡的用預設程式開，其他的、執行檔一律「在資料夾中顯示」（08 §1）
 */
export function localPath(href: unknown): string | null {
  if (typeof href !== 'string') return null;
  const h = href.trim();
  let p: string;
  if (/^file:/i.test(h)) {
    try {
      p = decodeURIComponent(new URL(h).pathname).replace(/^\/([a-zA-Z]:)/, '$1');
    } catch {
      return null;
    }
  } else {
    // Markdown 會把網址裡的反斜線、中文編碼（C:%5C…）：先解回來
    try {
      p = decodeURIComponent(h);
    } catch {
      p = h;
    }
  }
  if (!/^[a-zA-Z]:[\\/]/.test(p)) return null;
  return p.replace(/\//g, '\\');
}

/**
 * 回答裡的樹裡路徑連結（`/下載/報價單.pdf`、`/助理的資料夾/週報.md`，助理看到的檔案位置；全面檢查）：
 * `/` 開頭、不是 `//` 開頭的；不是回傳 null。電腦上的位置由 Agent 用這個對話的掛載樹換（跟檔案工具同一棵）
 */
export function treePath(href: unknown): string | null {
  if (typeof href !== 'string') return null;
  const h = href.trim();
  let p: string;
  try {
    p = decodeURIComponent(h);
  } catch {
    p = h;
  }
  return /^\/(?!\/)/.test(p) ? p : null;
}

/** 點了會直接執行的檔案：不開，只在資料夾中顯示 */
const EXECUTABLE =
  /\.(exe|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|msi|msp|scr|lnk|url|reg|hta|cpl|jar|pif|scf|inf|py|pyw|appref-ms)$/i;
export function isExecutable(p: string): boolean {
  return EXECUTABLE.test(p.trim());
}

/** 拿掉數學寫法（側欄是純文字，顯示不了公式）；價格的 $ 先保護起來（跟畫面顯示同一套規則） */
function withoutMath(text: string): string {
  return protectCurrency(text)
    .replace(/(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$/g, ' ')
    .replace(/(?<!\\)\$[^$\n]+?(?<!\\)\$/g, ' ')
    .replace(/\\\$/g, '$')
    .replace(/ {2,}/g, ' ');
}

/** 回答的純文字（側欄的回答開頭、任務完成的通知）：拿掉 Markdown 符號（粗體、標題、清單、程式碼、表格），換行變空格 */
export function plainText(md: string): string {
  return withoutMath(md)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*\|?[-:| ]+\|[-:| ]*$/gm, ' ')
    .replace(/[*_`#>|]+/g, '')
    .replace(/^\s*(?:[-+]|\d+\.)\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 回答開頭顯示幾個字（側欄的回答開頭、任務完成的通知） */
export const PREVIEW_MAX = 80;
