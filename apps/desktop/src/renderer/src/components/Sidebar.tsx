// 側欄（10 §6.1、§6.2）：個人檔案列、搜尋標題、對話清單（日期分組、回答中小轉圈、右鍵選單）、左下角設定
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ThreadSummary } from '@projecta/shared';
import { api, type AppState } from '../state';
import { IcGear, IcPencil, IcSearch, IcTasks, IcTrash } from './icons';
import { colorOf, ProfileMenu } from './Profiles';

const DAY = 864e5;
function groupOf(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const n = Math.round((start(now) - start(d)) / DAY);
  return n <= 0 ? '今天' : n === 1 ? '昨天' : n <= 7 ? '前 7 天' : n <= 30 ? '前 30 天' : '更早';
}
const WEEK = '日一二三四五六';
const fmtDate = (iso: string) => {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEK[d.getDay()]}）${p(d.getHours())}:${p(d.getMinutes())}`;
};

function Highlight({ text, q }: { text: string; q: string }) {
  if (!q) return <>{text}</>;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + q.length)}</mark>
      {text.slice(i + q.length)}
    </>
  );
}

export function Sidebar({ s }: { s: AppState }) {
  const [q, setQ] = useState('');
  const [ctx, setCtx] = useState<{ t: ThreadSummary; x: number; y: number } | null>(null);
  const [ren, setRen] = useState<{ t: ThreadSummary; v: string } | null>(null);
  const [del, setDel] = useState<ThreadSummary | null>(null);
  const [pm, setPm] = useState(false);
  const renRef = useRef<HTMLInputElement>(null);
  const ctxRef = useRef<HTMLDivElement>(null);
  /** 右鍵選單的位置：從滑鼠位置開始，超出視窗就往上、往左移（離邊緣 8px） */
  const [ctxPos, setCtxPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = ctxRef.current;
    if (!ctx || !el) return setCtxPos(null);
    const m = 8;
    setCtxPos({
      left: Math.max(m, Math.min(ctx.x, window.innerWidth - el.offsetWidth - m)),
      top: Math.max(m, Math.min(ctx.y, window.innerHeight - el.offsetHeight - m)),
    });
  }, [ctx]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      setCtx(null);
      if (!(e.target as Element | null)?.closest?.('.acct')) setPm(false);
    };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, []);
  useEffect(() => {
    if (ren && renRef.current) {
      renRef.current.focus();
      renRef.current.select();
    }
  }, [ren?.t.id]);

  // 新對話送出後、清單還沒讀到它之前：先放一列暫用的（標題用第一則訊息、「正在產生標題…」）
  const list: (ThreadSummary & { pending?: boolean })[] = [...s.threads];
  if (s.current && !list.some((t) => t.id === s.current) && s.pendingTitles[s.current]) {
    const now = new Date().toISOString();
    list.unshift({
      id: s.current,
      title: s.pendingTitles[s.current]!,
      createdAt: now,
      updatedAt: now,
      preview: '',
      pending: true,
    });
  }
  const query = q.trim();
  const shown = list.filter((t) => !query || t.title.toLowerCase().includes(query.toLowerCase()));

  let lastGroup = '';
  const saveRename = async () => {
    if (!ren || !ren.v.trim()) return;
    await api.threads.rename(ren.t.id, ren.v.trim());
    setRen(null);
    void s.loadThreads();
  };

  return (
    <aside className="side">
      {/* 個人檔案列（UI-04）：點開切換、新增、管理 */}
      <div className="pull acct" onKeyDown={(e) => e.key === 'Escape' && setPm(false)}>
        <button
          className={pm ? 'open' : ''}
          aria-haspopup="menu"
          aria-expanded={pm}
          aria-label="切換個人檔案"
          onClick={() => setPm((v) => !v)}
        >
          <span className="av" style={{ background: colorOf(s.profile?.color).fill }}>
            {(s.profile?.name ?? '我').slice(0, 1)}
          </span>
          <span className="nm">{s.profile?.name ?? ''}</span>
          <svg
            className="chev"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M7 10l5 5 5-5" />
          </svg>
        </button>
        <ProfileMenu s={s} open={pm} onClose={() => setPm(false)} />
      </div>
      <label className={'search' + (query ? ' has' : '')}>
        <IcSearch />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && setQ('')}
          placeholder="搜尋對話"
          aria-label="搜尋對話"
        />
        <button className="qx" aria-label="清除搜尋" onClick={(e) => (e.preventDefault(), setQ(''))}>
          ✕
        </button>
      </label>
      <div className="tlist">
        {!shown.length && (
          <div className="tempty">
            {query ? `沒有標題含「${query}」的對話` : '還沒有對話。在右邊輸入訊息，就會出現在這裡。'}
          </div>
        )}
        {shown.map((t) => {
          const g = groupOf(t.updatedAt);
          const head = g !== lastGroup ? <div className="grp">{g}</div> : null;
          lastGroup = g;
          const pending = t.pending || (!t.title && s.runningThreads.has(t.id));
          return (
            <div key={t.id}>
              {head}
              <div
                className={'th' + (t.id === s.current ? ' cur' : '') + (s.runningThreads.has(t.id) ? ' running' : '')}
                onClick={() => s.openThread(t.id)}
                onContextMenu={(e) => {
                  if (t.pending) return;
                  e.preventDefault();
                  e.stopPropagation();
                  setCtx({ t, x: e.clientX, y: e.clientY });
                }}
              >
                <b>
                  {/* 任務執行開的對話：前面一個時鐘（07 §5.9 ③、UI-06） */}
                  {t.task && (
                    <span className="tclock" title="任務自動執行">
                      <IcTasks />
                    </span>
                  )}
                  {pending ? (
                    <span className="pend">{t.title || '新對話'}</span>
                  ) : (
                    <Highlight text={t.title} q={query} />
                  )}
                </b>
                <small>{pending ? '正在產生標題…' : t.preview}</small>
                <i className="run" title="回答中" />
              </div>
            </div>
          );
        })}
      </div>
      <button
        className={'foot' + (s.view.page === 'settings' ? ' on' : '')}
        onClick={() => s.setView(s.view.page === 'settings' ? { page: 'chat' } : { page: 'settings', cat: 'model' })}
      >
        <IcGear />
        設定
      </button>

      {/* 右鍵選單：資訊、重新命名、刪除（作用在按右鍵的那個對話，不切換過去） */}
      <div
        className={'menu ctx' + (ctx ? ' on' : '')}
        role="menu"
        ref={ctxRef}
        style={ctx ? (ctxPos ?? { left: ctx.x, top: ctx.y }) : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        {ctx && (
          <>
            <div className="minfo">
              <b>{ctx.t.model ?? '—'}</b>
              <small>
                {ctx.t.provider ?? ''} · 建立於 {fmtDate(ctx.t.createdAt)}
              </small>
            </div>
            <div className="msep" />
            <div
              className="mi"
              onClick={() => {
                setRen({ t: ctx.t, v: ctx.t.title });
                setCtx(null);
              }}
            >
              <IcPencil />
              重新命名
            </div>
            <div
              className="mi danger"
              onClick={() => {
                setDel(ctx.t);
                setCtx(null);
              }}
            >
              <IcTrash />
              刪除對話…
            </div>
          </>
        )}
      </div>

      <div className={'alert-bg' + (ren ? ' on' : '')}>
        <div className="alert ren" role="dialog" aria-labelledby="renT">
          <b id="renT">重新命名對話</b>
          <input
            ref={renRef}
            maxLength={40}
            aria-label="對話標題"
            value={ren?.v ?? ''}
            onChange={(e) => ren && setRen({ ...ren, v: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void saveRename();
              if (e.key === 'Escape') setRen(null);
            }}
          />
          <div className="row">
            <button onClick={() => setRen(null)}>取消</button>
            <button className="pri" disabled={!ren?.v.trim()} onClick={() => void saveRename()}>
              儲存
            </button>
          </div>
        </div>
      </div>

      <div className={'alert-bg' + (del ? ' on' : '')} onKeyDown={(e) => e.key === 'Escape' && setDel(null)}>
        <div className="alert" role="alertdialog">
          <b>刪除「{del?.title}」？</b>
          <p>對話內容和附件都會刪除，無法復原。</p>
          <div className="row">
            <button autoFocus onClick={() => setDel(null)}>
              取消
            </button>
            <button
              className="del"
              onClick={async () => {
                if (del) await api.threads.delete(del.id);
                setDel(null);
                void s.loadThreads();
              }}
            >
              刪除
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
