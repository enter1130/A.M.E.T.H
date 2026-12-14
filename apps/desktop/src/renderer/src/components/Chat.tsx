// 主視窗的對話區（10 §6.1、§6.4）：對話頭、側欄開關、拖檔案的虛線框；裡面的訊息區和輸入區用 ChatBox（跟懸浮球小面板共用）
import { useRef, useState } from 'react';
import { type AppState } from '../state';
import { Bot } from './Bot';
import { IcClip, IcDown, IcPlus, IcSidebar } from './icons';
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
  // 檔案正拖在對話區上面：虛線框從迴紋針展開到整個對話區（10 §6.4）
  const [dragging, setDragging] = useState(false);
  const [origin, setOrigin] = useState({ x: 24, y: 0 });
  const dragDepth = useRef(0);
  const dropRef = useRef<HTMLDivElement>(null);
  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  /** 虛線框的圓心放在迴紋針上 */
  const dropOrigin = () => {
    const d = dropRef.current?.getBoundingClientRect();
    const a = b.attRef.current?.getBoundingClientRect();
    if (d && a) setOrigin({ x: a.left + a.width / 2 - d.left, y: a.top + a.height / 2 - d.top });
  };

  return (
    <section
      ref={chatRef}
      className="chat"
      // 拖檔案到對話區：虛線框從迴紋針展開到整個對話區，放開後縮回迴紋針、收進附件球（10 §6.4）
      onDragEnter={(e) => {
        if (!hasFiles(e) || b.noLlm) return;
        e.preventDefault();
        if (dragDepth.current++ === 0) dropOrigin();
        setDragging(true);
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) e.preventDefault();
      }}
      onDragLeave={() => {
        if (--dragDepth.current <= 0) {
          dragDepth.current = 0;
          setDragging(false);
        }
      }}
      onDrop={(e) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragging(false);
        if (b.noLlm || !e.dataTransfer.files.length) return;
        // 等虛線框縮回迴紋針再收進去，數字才跳出來
        const list = Array.from(e.dataTransfer.files);
        setTimeout(() => b.addFiles(list), reducedMotion() ? 0 : MS.dropZone);
      }}
    >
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
      <div
        ref={dropRef}
        className={'drop' + (dragging ? ' on' : '')}
        style={{ '--ox': `${origin.x}px`, '--oy': `${origin.y}px` } as React.CSSProperties}
      >
        <div>
          <IcClip />
          放開以加入附件
        </div>
      </div>
      {b.agstEl}
      {b.composer}
    </section>
  );
}
