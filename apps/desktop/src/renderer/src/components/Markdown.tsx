// 回答的 Markdown（10 §6.3）：段落、粗體、標題、清單、表格（數字靠右）、行內程式碼；程式碼區塊有語言名稱和「複製」
// 用 react-markdown，不用 dangerouslySetInnerHTML；連結不在 App 裡開（08 §1 不讓頁面跳走）
// 中文粗體：remark-cjk-friendly（「…」**後面接中文時粗體才會生效）；數學：remark-math＋KaTeX（$…$、$…$），價格的 $ 先跳脫（2026-11-26）
import { Children, isValidElement, useState, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import 'katex/dist/katex.min.css';
import { protectCurrency } from '@projecta/shared';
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

const components: Components = {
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
  // 連結：只顯示文字和網址，不在 App 裡打開
  a: ({ children, href }) => (
    <a title={href} onClick={(e) => e.preventDefault()}>
      {children}
    </a>
  ),
  img: ({ alt }) => <span>{alt}</span>,
};

export function Markdown({ text }: { text: string }) {
  return (
    <ReactMarkdown
      remarkPlugins={[remarkGfm, remarkCjkFriendly, remarkMath]}
      rehypePlugins={[rehypeKatex]}
      components={components}
    >
      {protectCurrency(text)}
    </ReactMarkdown>
  );
}
