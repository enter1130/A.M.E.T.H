// 回答的 Markdown（10 §6.3）：段落、粗體、標題、清單、表格（數字靠右）、行內程式碼；程式碼區塊有語言名稱和「複製」，照語言上色
// 用 Streamdown（AI SDK 文件推的串流 Markdown，技術驗證 32）：回答切成一段一段，正在打的只重算最後一段；沒打完的語法先補好。
// 只用它的功能（使用者 2026-12-08）：它自帶的元件（Tailwind 樣式、表格的英文按鈕）全部換回普通的 HTML 標籤，再用我們自己的元件和 CSS；
// 不用它預設的 rehype 外掛（顯示 HTML、連結檢查）：跟原本一樣不顯示 HTML。不用 dangerouslySetInnerHTML；連結用預設瀏覽器開，不在 App 裡開（08 §1 不讓頁面跳走）
// 程式碼上色（UI-29，2026-12-17）：Streamdown 官方的上色外掛（@streamdown/code，Shiki，github-light／github-dark），只拿它算的顏色，畫在我們自己的程式碼區塊
// 中文粗體：remark-cjk-friendly（「…」**後面接中文時粗體才會生效）；數學：remark-math＋KaTeX（$…$、$…$），價格的 $ 先跳脫（2026-11-26）
import {
  Children,
  createElement,
  Fragment,
  isValidElement,
  memo,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  defaultComponents,
  defaultUrlTransform,
  Streamdown,
  useIsCodeFenceIncomplete,
  type Components,
  type UrlTransform,
} from 'streamdown';
import { createPortal } from 'react-dom';
import { code as shiki } from '@streamdown/code';
import rehypeKatex from 'rehype-katex';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import 'katex/dist/katex.min.css';
import { localPath, protectCurrency, protectWindowsLinks, treePath, webLink } from '@projecta/shared';
import { api } from '../state';
import { runChat } from './chatErr';
import { useFileMenu, type FileAction } from './FileButton';
import { basename } from '../util';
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

export function CopyButton({ text }: { text: string }) {
  // 按了之後的結果（1.2 秒後變回「複製」）：寫進剪貼簿成功才寫「已複製」
  const [done, setDone] = useState<'' | '已複製' | '複製失敗'>('');
  return (
    <button
      className="cbtn"
      onClick={() => {
        void navigator.clipboard.writeText(text).then(
          () => setDone('已複製'),
          () => setDone('複製失敗'),
        );
        setTimeout(() => setDone(''), 1200);
      }}
    >
      <IcCopy />
      {done || '複製'}
    </button>
  );
}

const textOf = (n: ReactNode): string =>
  Children.toArray(n)
    .map((c) =>
      typeof c === 'string' ? c : isValidElement(c) ? textOf((c.props as { children?: ReactNode }).children) : '',
    )
    .join('');

/** 外掛認得的語言名稱（Shiki 的） */
type Language = Parameters<typeof shiki.supportsLanguage>[0];

/**
 * 程式碼：認得的語言照 Shiki 算的顏色畫（淺色、深色各一個，CSS 照主題選）；語言第一次用到要先載入，
 * 載好前和認不得的語言是一個顏色（外掛本來的行為：先回 null，載好再通知）。正在打的那段告訴外掛還沒完，它不快取
 */
function CodeText({ text, lang }: { text: string; lang: string }) {
  const [, loaded] = useState(0);
  const incomplete = useIsCodeFenceIncomplete();
  const language = lang as Language;
  const result =
    lang && shiki.supportsLanguage(language)
      ? shiki.highlight({ code: text, language, themes: shiki.getThemes(), isIncomplete: incomplete }, () =>
          loaded((n) => n + 1),
        )
      : null;
  if (!result) return <pre>{text}</pre>;
  return (
    <pre>
      {result.tokens.map((line, i) => (
        <Fragment key={i}>
          {i > 0 && '\n'}
          {line.map((t, j) => (
            <span key={j} style={{ '--c': t.htmlStyle?.color, '--cd': t.htmlStyle?.['--shiki-dark'] } as CSSProperties}>
              {t.content}
            </span>
          ))}
        </Fragment>
      ))}
    </pre>
  );
}

const NUM = /^[\s$€¥NT]*[-+]?[\d,]+(\.\d+)?\s*%?$/;

/** Streamdown 自帶的元件全部換回普通的 HTML 標籤（不要它的樣式和按鈕）；node 是它給的語法樹，不放到畫面上 */
const plain = Object.fromEntries(
  Object.keys(defaultComponents).map((tag) => [
    tag,
    ({ node: _node, ...props }: Record<string, unknown>) => createElement(tag, props),
  ]),
) as Components;

/** 回答裡的本機檔案連結：開啟交給 Main 決定（授權內的用預設程式開，執行檔、授權外的在資料夾中顯示），右鍵同檔案標籤 */
const LINK_ACTIONS: readonly (FileAction | null)[] = [
  ['開啟', (p) => api.app.openLocalLink(p), '打不開'],
  ['在資料夾中顯示', (p) => api.app.openLocalLink(p, true), '顯示不了'],
];
function FileLink({ file, children }: { file: string; children: ReactNode }) {
  const f = useFileMenu(file, basename(file), LINK_ACTIONS);
  return (
    <>
      <a href="#" title={file} onClick={f.onClick} onContextMenu={f.onContextMenu}>
        {children}
      </a>
      {/* 選單是 <div>，不能放在段落 <p> 裡：放到 body */}
      {createPortal(f.menu, document.body)}
    </>
  );
}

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
        <CodeText text={text} lang={lang} />
      </div>
    );
  },
  td: ({ children }) => <td className={NUM.test(textOf(children)) ? 'n' : undefined}>{children}</td>,
  // 連結：用預設瀏覽器打開（只有 http/https），不在 App 裡打開；滑過顯示網址
  // 本機檔案連結（2026-11-30）：授權資料夾或附件裡的用預設程式開，其他的、執行檔在資料夾中顯示（Main 決定）；右鍵同檔案標籤（UI-38 ⑨）。
  // 樹裡路徑（/下載/報價單.pdf，全面檢查）一樣，Main 先換成電腦上的位置，對不到寫「找不到這個檔案」
  a: ({ children, href }) => {
    const url = webLink(href);
    const file = url ? null : (localPath(href) ?? treePath(href));
    if (file) return <FileLink file={file}>{children}</FileLink>;
    return (
      <a
        href={url ?? undefined}
        title={href}
        onClick={(e) => {
          e.preventDefault();
          if (url) void runChat(() => api.app.openExternal(url), '打不開這個網址');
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
