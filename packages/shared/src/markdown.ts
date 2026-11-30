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
