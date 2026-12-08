// 回答的 Markdown（10 §6.3）：段落、粗體、標題、清單、表格（數字靠右）、行內程式碼；程式碼區塊有語言名稱和「複製」
// 用 Streamdown（AI SDK 文件推的串流 Markdown，技術驗證 32）：回答切成一段一段，正在打的只重算最後一段；沒打完的語法先補好。
// 只用它的功能（使用者 2026-12-08）：它自帶的元件（Tailwind 樣式、表格的英文按鈕）全部換回普通的 HTML 標籤，再用我們自己的元件和 CSS；
// 不用它預設的 rehype 外掛（顯示 HTML、連結檢查）：跟原本一樣不顯示 HTML。不用 dangerouslySetInnerHTML；連結用預設瀏覽器開，不在 App 裡開（08 §1 不讓頁面跳走）
// 中文粗體：remark-cjk-friendly（「…」**後面接中文時粗體才會生效）；數學：remark-math＋KaTeX（$…$、$…$），價格的 $ 先跳脫（2026-11-26）
import { Children, createElement, isValidElement, memo, useState, type ReactNode } from 'react';
import { defaultComponents, defaultUrlTransform, Streamdown, type Components, type UrlTransform } from 'streamdown';
import rehypeKatex from 'rehype-katex';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import 'katex/dist/katex.min.css';
import { localPath, protectCurrency, protectWindowsLinks, webLink } from '@projecta/shared';
import { api } from '../state';
import { IcCopy } from './icons';

const LANG: Record<string, string> = {
  js: 'JavaScript',
  javascript: 'JavaScript',
  ts: 'TypeScript',
  typescript: 'TypeScript',
  py: 'Python',
  python: 'Python',
  sh: 'Shell',
  bash: 'Shell',
  powershell: 'PowerShell',
  ps1: 'PowerShell',
  sql: 'SQL',
  json: 'JSON',
  html: 'HTML',
  css: 'CSS',
  excel: 'Excel 公式',
  csv: 'CSV',
};

export function CopyButton({ text, label = '複製' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      className="cbtn"
      onClick={() => {
        void navigator.clipboard.writeText(text);
        setDone(true);
        setTimeout(() => setDone(false), 1200);
      }}
    >
      <IcCopy />
      {done ? '已複製' : label}
    </button>
  );
}

const textOf = (n: ReactNode): string =>
  Children.toArray(n)
    .map((c) =>
      typeof c === 'string' ? c : isValidElement(c) ? textOf((c.props as { children?: ReactNode }).children) : '',
    )
    .join('');

const NUM = /^[\s$€¥NT]*[-+]?[\d,]+(\.\d+)?\s*%?$/;

/** Streamdown 自帶的元件全部換回普通的 HTML 標籤（不要它的樣式和按鈕）；node 是它給的語法樹，不放到畫面上 */
const plain = Object.fromEntries(
  Object.keys(defaultComponents).map((tag) => [
    tag,
    ({ node: _node, ...props }: Record<string, unknown>) => createElement(tag, props),
  ]),
) as Components;

const components: Components = {
  ...plain,
  pre: ({ children }) => {
    const code = Children.toArray(children)[0];
    const cls = isValidElement(code) ? String((code.props as { className?: string }).className ?? '') : '';
    const lang = /language-([\w-]+)/.exec(cls)?.[1]?.toLowerCase() ?? '';
    const text = textOf(children).replace(/\n$/, '');
    return (
      <div className="code">
        <div className="ch">
          {LANG[lang] ?? (lang || '程式碼')}
          <span className="sp" />
          <CopyButton text={text} />
        </div>
        <pre>{text}</pre>
      </div>
    );
  },
  td: ({ children }) => <td className={NUM.test(textOf(children)) ? 'n' : undefined}>{children}</td>,
  // 連結：用預設瀏覽器打開（只有 http/https），不在 App 裡打開；滑過顯示網址
  // 本機檔案連結（2026-11-30）：授權資料夾或附件裡的用預設程式開，其他的、執行檔在資料夾中顯示（Main 決定）
  a: ({ children, href }) => {
    const url = webLink(href);
    const file = url ? null : localPath(href);
    return (
      <a
        href={url ?? (file ? '#' : undefined)}
        title={file ?? href}
        onClick={(e) => {
          e.preventDefault();
          if (url) void api.app.openExternal(url).catch(() => {});
          else if (file) void api.app.openLocalLink(file).catch(() => {});
        }}
      >
        {children}
      </a>
    );
  },
  img: ({ alt }) => <span>{alt}</span>,
};

const remarkPlugins = [remarkGfm, remarkCjkFriendly, remarkMath];
const rehypePlugins = [rehypeKatex];
// 預設會清掉 file: 這類網址：本機檔案連結保留下來（點了由 Main 檢查）
const urlTransform: UrlTransform = (u, key, node) => (localPath(u) ? u : defaultUrlTransform(u, key, node));

/**
 * 文字沒變就不重算（memo）：回答時每來一個字整個對話區都會重繪，舊回答不用重新解析。
 * streaming：正在打的那一段（Streamdown 只重算最後一段、補好沒打完的語法）
 */
export const Markdown = memo(function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <Streamdown
      mode={streaming ? 'streaming' : 'static'}
      isAnimating={streaming}
      controls={false}
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={components}
      urlTransform={urlTransform}
      className="md"
    >
      {protectCurrency(protectWindowsLinks(text))}
    </Streamdown>
  );
});
