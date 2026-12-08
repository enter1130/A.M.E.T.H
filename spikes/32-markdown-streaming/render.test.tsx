// 技術驗證 32：回答的 Markdown 在串流時只重算新的（README 待辦第 2 項）
// 三種寫法用同一份長回答比：
//   現在：react-markdown（整則 memo，正在打的那則每來幾個字整則重新解析）
//   A 分段記憶：AI SDK 官方範例的做法（marked 切段、每段 memo），外掛照舊
//   B Streamdown 2.8.1：內建分段、補好沒打完的 Markdown
// 量：模擬一次來幾個字，每次更新（React 重畫）花多久；檢查：App 現在的功能還在不在
// 畫面用 happy-dom 模擬（不是真的 Chromium：看三者的比例，不看絕對值）。不呼叫 LLM、不碰使用者資料
// 執行：PowerShell，專案根目錄 npx vitest run -c spikes/32-markdown-streaming/vitest.config.ts
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import fs from 'node:fs';
import { Children, createElement, isValidElement, memo, act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import rehypeKatex from 'rehype-katex';
import remarkCjkFriendly from 'remark-cjk-friendly';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { marked } from 'marked';
import { defaultComponents, Streamdown } from 'streamdown';
import { afterAll, describe, expect, it } from 'vitest';
import { localPath, protectCurrency, protectWindowsLinks, webLink } from '../../packages/shared/src/index.js';

const OUT = 'spikes/32-markdown-streaming/out.json';
const out: Record<string, unknown> = {};
afterAll(() => fs.writeFileSync(OUT, JSON.stringify(out, null, 2)));

// ---- App 現在的自訂元件（照 apps/desktop/src/renderer/src/components/Markdown.tsx，點連結的部分拿掉）----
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
          {lang || '程式碼'}
          <button className="cbtn">複製</button>
        </div>
        <pre>{text}</pre>
      </div>
    );
  },
  td: ({ children }) => <td className={NUM.test(textOf(children)) ? 'n' : undefined}>{children}</td>,
  a: ({ children, href }) => {
    const url = webLink(href);
    const file = url ? null : localPath(href);
    return (
      <a href={url ?? (file ? '#' : undefined)} title={file ?? href} data-file={file ?? undefined}>
        {children}
      </a>
    );
  },
  img: ({ alt }) => <span className="noimg">{alt}</span>,
};
const remarkPlugins = [remarkGfm, remarkCjkFriendly, remarkMath];
const rehypePlugins = [rehypeKatex];
const urlTransform = (u: string) => (localPath(u) ? u : defaultUrlTransform(u));
const prep = (t: string) => protectCurrency(protectWindowsLinks(t));

/** 現在 */
const Now = memo(function Now({ text }: { text: string }) {
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components} urlTransform={urlTransform}>
      {prep(text)}
    </ReactMarkdown>
  );
});

/** A：分段記憶（AI SDK 範例：marked.lexer 切段，每段 memo） */
const Block = memo(function Block({ md }: { md: string }) {
  return (
    <ReactMarkdown remarkPlugins={remarkPlugins} rehypePlugins={rehypePlugins} components={components} urlTransform={urlTransform}>
      {md}
    </ReactMarkdown>
  );
});
const Split = memo(function Split({ text }: { text: string }) {
  const blocks = marked.lexer(prep(text)).map((t) => t.raw);
  return (
    <>
      {blocks.map((b, i) => (
        <Block key={i} md={b} />
      ))}
    </>
  );
});

/** B：Streamdown（外掛、自訂元件照現在的） */
const Sd = memo(function Sd({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <Streamdown
      mode={streaming ? 'streaming' : 'static'}
      isAnimating={!!streaming}
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={components as never}
      urlTransform={urlTransform as never}
    >
      {prep(text)}
    </Streamdown>
  );
});

/**
 * B'：Streamdown 只用功能（使用者 2026-12-08 選的）：它自帶的元件（Tailwind 樣式、表格按鈕）全部換回普通的 HTML 標籤，
 * 再蓋上 App 自己的元件；不要它的預設外掛（顯示 HTML、連結安全檢查）、不要按鈕
 */
const plain = Object.fromEntries(
  Object.keys(defaultComponents).map((tag) => [
    tag,
    ({ node: _node, ...props }: Record<string, unknown>) => createElement(tag, props),
  ]),
);
const SdPlain = memo(function SdPlain({ text, streaming }: { text: string; streaming?: boolean }) {
  return (
    <Streamdown
      mode={streaming ? 'streaming' : 'static'}
      isAnimating={!!streaming}
      controls={false}
      remarkPlugins={remarkPlugins}
      rehypePlugins={rehypePlugins}
      components={{ ...plain, ...components } as never}
      urlTransform={urlTransform as never}
      className="md"
    >
      {prep(text)}
    </Streamdown>
  );
});

type Kind = 'now' | 'split' | 'streamdown' | 'plain';
const view = (k: Kind, text: string, streaming = false) =>
  k === 'now' ? (
    <Now text={text} />
  ) : k === 'split' ? (
    <Split text={text} />
  ) : k === 'plain' ? (
    <SdPlain text={text} streaming={streaming} />
  ) : (
    <Sd text={text} streaming={streaming} />
  );

// ---- 測試用的回答 ----
const SECTION = (i: number) => `## 第 ${i} 部分

這一段說明**「重點」**跟價格 $100 和 $200 的差別，還有行內程式碼 \`npm run dev\`，以及公式 $E = mc^2$。

| 項目 | 數量 | 金額 |
|---|---|---|
| 筆電 | 2 | 52,000 |
| 螢幕 | 3 | 15,600 |

\`\`\`python
def total(items):
    return sum(i.price for i in items)
\`\`\`

$$
\\int_0^1 x^2\\,dx = \\frac{1}{3}
$$

- 參考 [官方文件](https://example.com/docs)
- 本機檔案 [報告.pdf](C:\\Users\\me\\Documents\\報告.pdf)
- 圖片 ![示意圖](https://example.com/a.png)
- HTML <b>不該變粗</b> <script>alert(1)</script>

`;
const ANSWER = Array.from({ length: 12 }, (_, i) => SECTION(i + 1)).join('');

function mount() {
  const el = document.createElement('div');
  document.body.appendChild(el);
  const root = createRoot(el);
  return { el, root, done: () => (root.unmount(), el.remove()) };
}

describe('技術驗證 32', { timeout: 600_000 }, () => {
  it('功能檢查：完整的回答', async () => {
    const res: Record<string, unknown> = {};
    for (const k of ['now', 'split', 'streamdown', 'plain'] as Kind[]) {
      const m = mount();
      await act(async () => m.root.render(view(k, SECTION(1))));
      await act(async () => new Promise((r) => setTimeout(r, 50)));
      const el = m.el;
      const tds = [...el.querySelectorAll('td')];
      const links = [...el.querySelectorAll('a')];
      res[k] = {
        數字靠右: tds.filter((t) => t.className === 'n').map((t) => t.textContent),
        程式碼區塊: [...el.querySelectorAll('.code .ch')].map((x) => x.textContent),
        有複製按鈕: el.querySelectorAll('.code .cbtn').length,
        KaTeX: el.querySelectorAll('.katex').length,
        價格沒變成數學: (el.textContent ?? '').includes('$100') && (el.textContent ?? '').includes('$200'),
        // Streamdown 預設把粗體畫成 <span data-streamdown="strong">
        中文粗體: [...el.querySelectorAll('strong, [data-streamdown="strong"]')].map((x) => x.textContent),
        Streamdown多的按鈕: [...el.querySelectorAll('button')].filter((b) => !b.classList.contains('cbtn')).map((b) => b.getAttribute('title')),
        Streamdown自己的元件: [...new Set([...el.querySelectorAll('[data-streamdown]')].map((x) => x.getAttribute('data-streamdown')))],
        網頁連結: links.filter((a) => a.getAttribute('href')?.startsWith('https://')).map((a) => a.getAttribute('href')),
        本機連結: links.filter((a) => a.getAttribute('data-file')).map((a) => a.getAttribute('data-file')),
        連結總數: links.length,
        img: el.querySelectorAll('img').length,
        HTML變成元素: el.querySelectorAll('b, script').length,
        HTML文字: (el.textContent ?? '').includes('不該變粗'),
        外層多了什麼: [...new Set([...el.querySelectorAll('*')].map((x) => x.tagName.toLowerCase()))]
          .filter((t) => !['h2', 'p', 'strong', 'code', 'span', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div', 'button', 'pre', 'ul', 'li', 'a'].includes(t))
          .slice(0, 15),
      };
      if (k === 'streamdown') res.streamdownHtml = el.innerHTML.slice(0, 3000);
      m.done();
    }
    out['功能檢查'] = res;
    console.log(JSON.stringify(res, null, 1));
    expect(res).toBeTruthy();
  });

  it('A 跟現在畫出來的一樣嗎（整份長回答）', async () => {
    const html: Record<string, string> = {};
    for (const k of ['now', 'split', 'plain'] as Kind[]) {
      const m = mount();
      await act(async () => m.root.render(view(k, ANSWER)));
      await act(async () => new Promise((r) => setTimeout(r, 50)));
      // 分段時段落之間的換行不一樣：只比元素和文字
      html[k] = m.el.innerHTML.replace(/>\s+</g, '><');
      m.done();
    }
    // B' 外面多一層 Streamdown 的 <div class="md">：拿掉再比
    html.plain = html.plain!.replace(/^<div class="[^"]*">/, '').replace(/<\/div>$/, '');
    out["B' 跟現在一樣"] = html.now === html.plain;
    if (html.now !== html.plain) {
      let j = 0;
      while (j < html.now!.length && html.now![j] === html.plain![j]) j++;
      out["B' 跟現在第一個不同的地方"] = { 現在: html.now!.slice(Math.max(0, j - 150), j + 150), B: html.plain!.slice(Math.max(0, j - 150), j + 150) };
    }
    out['A 跟現在一樣'] = html.now === html.split;
    let i = 0;
    while (i < html.now.length && html.now[i] === html.split[i]) i++;
    out['A 跟現在第一個不同的地方'] = html.now === html.split ? null : { 現在: html.now.slice(Math.max(0, i - 150), i + 150), A: html.split.slice(Math.max(0, i - 150), i + 150) };
    console.log('A 跟現在一樣', html.now === html.split);
  });

  it('打到一半：沒收尾的粗體、程式碼區塊', async () => {
    const cases = { 粗體沒收尾: '這是**重要的', 程式碼沒結束: '看這段：\n\n```python\ndef a():\n    return 1', 表格打到一半: '| 項目 | 數量 |\n|---|---|\n| 筆電 | 2',
      // App 現在用 holdPartialLine 先藏起來的情況（只有符號的最後一行會閃一條分隔線）
      清單剛開始: '推薦：\n\n*   **',
      清單剛開始2: '推薦：\n\n*   **雞',
      只有星號: '推薦：\n\n***',
    };
    const res: Record<string, unknown> = {};
    for (const k of ['now', 'split', 'streamdown', 'plain'] as Kind[]) {
      const r: Record<string, unknown> = {};
      for (const [name, md] of Object.entries(cases)) {
        const m = mount();
        await act(async () => m.root.render(view(k, md, true)));
        await act(async () => new Promise((x) => setTimeout(x, 30)));
        r[name] = {
          文字: (m.el.textContent ?? '').slice(0, 60),
          粗體: m.el.querySelectorAll('strong, [data-streamdown="strong"]').length,
          程式碼區塊: m.el.querySelectorAll('.code, pre').length,
          表格: m.el.querySelectorAll('table').length,
          分隔線: m.el.querySelectorAll('hr').length,
          清單: m.el.querySelectorAll('li').length,
        };
        m.done();
      }
      res[k] = r;
    }
    out['打到一半'] = res;
    console.log(JSON.stringify(res, null, 1));
  });

  it('串流時每次更新多久', async () => {
    const STEP = 20; // 一次來幾個字
    const res: Record<string, unknown> = {};
    for (const k of ['now', 'split', 'streamdown', 'plain'] as Kind[]) {
      const m = mount();
      const ms: number[] = [];
      for (let n = STEP; n < ANSWER.length + STEP; n += STEP) {
        const t = performance.now();
        await act(async () => m.root.render(view(k, ANSWER.slice(0, n), true)));
        ms.push(performance.now() - t);
      }
      m.done();
      const tail = ms.slice(-Math.ceil(ms.length / 10)).sort((a, b) => a - b);
      const head = ms.slice(5, 5 + Math.ceil(ms.length / 10)).sort((a, b) => a - b);
      const med = (a: number[]) => Math.round(a[Math.floor(a.length / 2)]! * 10) / 10;
      res[k] = {
        更新次數: ms.length,
        '總共 ms': Math.round(ms.reduce((a, b) => a + b, 0)),
        '開頭 10% 每次中位數 ms': med(head),
        '最後 10% 每次中位數 ms': med(tail),
      };
      console.log(k, JSON.stringify(res[k]));
    }
    out['串流'] = { 回答字數: ANSWER.length, 一次幾個字: STEP, ...res };
  });
});
