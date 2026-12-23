// 自動測試：在主視窗的畫面上操作（照欄位的標籤找那一列，跟使用者看到的一樣）
import type { BrowserWindow } from 'electron';
import { until, wait, type Tools } from './common.js';

/** 頁面裡的小工具：只找看得見的元素 */
const PAGE = `(() => {
  const vis = (e) => e.checkVisibility();
  const all = (sel) => [...document.querySelectorAll(sel)].filter(vis);
  const labelOf = (r) => {
    const l = r.querySelector('.lbl');
    if (!l) return r.textContent.trim();
    return [...l.childNodes].filter((n) => n.nodeName !== 'SMALL').map((n) => n.textContent).join('').trim();
  };
  window.__ui = {
    find: (sel, text) => all(sel).find((e) => text === undefined || e.textContent.trim().startsWith(text)),
    row: (label) => all('.gr').find((r) => labelOf(r).startsWith(label)),
    set: (el, v) => {
      const proto = { TEXTAREA: HTMLTextAreaElement, SELECT: HTMLSelectElement }[el.tagName] ?? HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, v);
      el.dispatchEvent(new Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
    },
  };
  return true;
})()`;

const q = JSON.stringify;

export async function openScreen(t: Tools, win: BrowserWindow) {
  await t.js(PAGE);
  // 主視窗在自動測試時藏著：讓頁面照有焦點的樣子跑（離開欄位才存的靠 blur），按鍵走瀏覽器真的那條路
  const dbg = win.webContents.debugger;
  dbg.attach('1.3');
  await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true });

  /** 元素：選擇器＋開頭的字，或「那一列」裡的選擇器 */
  const el = (sel: string, text?: string) => `__ui.find(${q(sel)}, ${text === undefined ? 'undefined' : q(text)})`;
  const inRow = (label: string, sel?: string) => `__ui.row(${q(label)})${sel ? `?.querySelector(${q(sel)})` : ''}`;
  const read = <T>(code: string) => t.js<T | null>(`(() => (${code}) ?? null)()`);
  /** 等到讀得到（不是空的）；等不到回 null */
  const waitRead = async (code: string, ms = 5_000): Promise<string | null> => {
    const t0 = Date.now();
    for (;;) {
      const v = await read<string>(code);
      if (v || Date.now() - t0 > ms) return v;
      await wait(100);
    }
  };
  const act = async (target: string, code: string) => {
    if (!(await until(async () => !!(await read<boolean>(`!!(${target}) || null`)), 5_000)))
      throw new Error(`畫面上找不到：${target}（畫面：${await body()}）`);
    await t.js(`(() => { const e = ${target}; ${code}; return true; })()`);
    await wait(60);
  };
  const body = () => t.js<string>(`document.body.innerText.replace(/\\s+/g, ' ').slice(0, 500)`);
  const click = (target: string) => act(target, 'e.click()');
  return {
    el,
    inRow,
    read,
    body,
    click,
    act,
    /** 填欄位；離開欄位才存的，存檔由 blur 觸發 */
    fill: (target: string, v: string) => act(target, `e.focus(); __ui.set(e, ${q(v)})`),
    blur: () => t.js(`document.activeElement?.blur(); true`),
    focus: (target: string) => act(target, 'e.focus()'),
    key: async (key: string) => {
      const code = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 }[key] ?? 0;
      for (const type of ['rawKeyDown', 'keyUp'])
        await dbg.sendCommand('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: code });
      await wait(60);
    },
    type: async (text: string) => {
      await dbg.sendCommand('Input.insertText', { text });
      await wait(60);
    },
    /** 設定頁左邊的分類（在對話頁就先按「設定」） */
    cat: async (name: string) => {
      if (!(await t.js<boolean>(`!!document.querySelector('.settings')`))) await click(el('.side .foot'));
      await click(el('.scat .item', name));
    },
    title: () => read<string>(`document.querySelector('.back + h3')?.textContent`),
    /** 那一列下面的紅字；等它出現 */
    err: (label: string) => waitRead(`${inRow(label)}?.querySelector('small.err')?.textContent`),
    formErr: () => waitRead(`${el('.frm .ferr')}?.textContent`),
    note: (label: string) => read<string>(`${inRow(label)}?.querySelector('small')?.textContent`),
    on: (label: string) => read<string>(`${inRow(label)}?.querySelector('.switch')?.getAttribute('aria-pressed')`),
    /** 開著的確認視窗的字 */
    dialog: () => waitRead(`document.querySelector('dialog.alert[open]')?.textContent`),
    answer: (text: string) => click(el('dialog.alert[open] button', text)),
    has: (target: string) => read<boolean>(`!!(${target})`).then((x) => x === true),
    waitFor: (target: string, ms = 10_000) => until(() => read<boolean>(`!!(${target})`).then((x) => x === true), ms),
    close: async () => {
      await dbg.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: false });
      dbg.detach();
    },
  };
}
export type Screen = Awaited<ReturnType<typeof openScreen>>;
