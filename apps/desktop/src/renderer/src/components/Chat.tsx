// 主視窗的對話區（10 §6.1、§6.4）：對話頭、側欄開關、拖檔案的虛線框；裡面的訊息區和輸入區用 ChatBox（跟懸浮球小面板共用）
import { useRef } from 'react';
import { type AppState } from '../state';
import { Bot } from './Bot';
import { IcDown, IcPlus, IcSidebar } from './icons';
import { useDropZone } from './DropZone';
import { MS, reducedMotion } from '../page';
import { useChatBox } from './ChatBox';

/** 側欄寬度（含分隔線，跟 main-window.css 收起時的 margin-left 一樣）、訊息欄最寬（跟 CSS 的 --col 一樣） */
const SIDE_W = 231;
const COL_MAX = 760;

export function Chat({ s, sideOpen, onToggleSide }: { s: AppState; sideOpen: boolean; onToggleSide: () => void }) {
  const b = useChatBox(s);
  // 側欄動畫中（UI-04，2026-12-02）：訊息欄寬度先固定成「動畫前後比較窄的那個」，滑完放開——打開時一開始換一次行、收起時滑完再換一次，不會每一格都重排
  const chatRef = useRef<HTMLElement>(null);
  const freezeT = useRef(0);
  const toggleSide = () => {
    const el = chatRef.current;
    if (el && !reducedMotion()) {
      const w = el.clientWidth;
      const next = sideOpen ? w + SIDE_W : w - SIDE_W;
      el.style.setProperty('--col', `${Math.min(COL_MAX, Math.min(w, next) - 40)}px`);
      clearTimeout(freezeT.current);
      freezeT.current = window.setTimeout(() => el.style.removeProperty('--col'), MS.side + 20);
    }
    onToggleSide();
  };
  // 拖檔案到對話區：虛線框從迴紋針展開到整個對話區（10 §6.4）
  const drop = useDropZone(b);

  return (
    <section ref={chatRef} className="chat" {...drop.handlers}>
      <div className="chead">
        <button className="ibtn" aria-label="顯示或隱藏側欄" title="顯示或隱藏側欄" onClick={toggleSide}>
          <IcSidebar />
        </button>
        <b>{s.threadTitle(s.current)}</b>
        <span className="sp" />
        <button className="ibtn newchat" aria-label="新對話" title="新對話" onClick={s.newChat}>
          <IcPlus />
        </button>
      </div>
      <div className="msgs" ref={b.msgsRef} onScroll={b.onScroll}>
        {b.messages(
          <div className="hello">
            <Bot />
            <div className="ht">{b.helloText}</div>
          </div>,
        )}
      </div>
      <button
        className={'tobot' + (b.atBottom ? '' : ' on')}
        aria-label="捲到最新訊息"
        title="捲到最新訊息"
        onClick={() => b.msgsRef.current?.scrollTo({ top: b.msgsRef.current.scrollHeight, behavior: 'smooth' })}
      >
        <IcDown />
      </button>
      {b.attpop}
      {drop.el}
      {b.agstEl}
      {b.composer}
    </section>
  );
}
