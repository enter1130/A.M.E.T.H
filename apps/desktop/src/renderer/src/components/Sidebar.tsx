// 側欄（10 §6.1、§6.2）：個人檔案列、搜尋標題、對話清單（日期分組、回答中小轉圈、右鍵選單）、左下角設定
// 選取模式（2026-12-02，UI-04）：右鍵「選取…」進入；點一列＝勾選或取消；全選只選搜尋篩出來的；「完成」或 Esc 離開；勾好的一起刪除
import { useEffect, useState } from 'react';
import { DAY_MS, errText, fmtTaskTime, type ThreadSummary } from '@projecta/shared';
import { runChat, setChatErr } from './chatErr';
import { api, type AppState } from '../state';
import { IcChevDown, IcGear, IcPencil, IcSearch, IcSelect, IcStepWait, IcTasks, IcTrash } from './icons';
import { ProfileMenu } from './Profiles';
import { Avatar } from './controls';
import { Alert, Confirm } from './Alert';
import { Menu, menuOpen, useMenu } from './Menu';

function groupOf(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const n = Math.round((start(now) - start(d)) / DAY_MS);
  return n <= 0 ? '今天' : n === 1 ? '昨天' : n <= 7 ? '前 7 天' : n <= 30 ? '前 30 天' : '更早';
}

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
  /** 右鍵選單作用的對話 */
  const [ctx, setCtx] = useState<ThreadSummary | null>(null);
  const cm = useMenu();
  const pm = useMenu();
  const [ren, setRen] = useState<{ t: ThreadSummary; v: string } | null>(null);
  /** 要刪除的（右鍵刪一個，或選取模式勾好的那些） */
  const [del, setDel] = useState<ThreadSummary[] | null>(null);
  /** 選取模式：勾選的對話 ID；null＝沒有在選取 */
  const [sel, setSel] = useState<Set<string> | null>(null);

  // 選取模式：Esc 離開（刪除的確認框開著時，Esc 由確認框自己處理、不會傳到這裡；選單開著時 Esc 只關選單）
  useEffect(() => {
    if (!sel) return;
    const key = (e: KeyboardEvent) => e.key === 'Escape' && !e.isComposing && !menuOpen() && setSel(null);
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [!!sel]);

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

  // 選取模式：可以選的（還在產生標題的新對話不行）；全選只算搜尋篩出來的
  const selectable = shown.filter((t) => !t.pending);
  const allPicked = !!sel && selectable.length > 0 && selectable.every((t) => sel.has(t.id));
  const toggle = (id: string) =>
    setSel((cur) => {
      if (!cur) return cur;
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const deleteNow = async (list: ThreadSummary[]) => {
    // 一個一個刪（跟右鍵刪除同一條 threads.delete：Main 檢查屬於目前的個人檔案、刪附件；回答中、等確認中的先停掉）；
    // 刪不掉的原因寫在輸入膠囊上方（UI-38 ⑧）
    let bad = '';
    for (const t of list)
      await api.threads.delete(t.id).catch((e: unknown) => {
        bad = `刪不掉這段對話：${errText(e)}`;
      });
    setChatErr(bad);
    setDel(null);
    setSel(null);
    void s.loadThreads();
  };

  let lastGroup = '';
  const saveRename = async () => {
    if (!ren || !ren.v.trim()) return;
    // 改不了：原因寫在輸入膠囊上方，改名的欄位留著可以再按一次
    if (!(await runChat(() => api.threads.rename(ren.t.id, ren.v.trim()), '改不了標題'))) return;
    setRen(null);
    void s.loadThreads();
  };

  return (
    <aside className={'side' + (sel ? ' sel' : '')}>
      {/* 個人檔案列（UI-04）：點開切換、新增、管理 */}
      <div className="pull acct">
        <button className={pm.open ? 'open' : ''} aria-haspopup="menu" aria-label="切換個人檔案" {...pm.trigger}>
          <Avatar name={s.profile?.name} color={s.profile?.color} />
          <span className="nm">{s.profile?.name ?? ''}</span>
          <IcChevDown />
        </button>
        <ProfileMenu s={s} m={pm} />
      </div>
      <label className={'search' + (query ? ' has' : '')}>
        <IcSearch />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && !e.nativeEvent.isComposing && setQ('')}
          placeholder="搜尋對話"
          aria-label="搜尋對話"
        />
        <button className="qx" aria-label="清除搜尋" onClick={(e) => (e.preventDefault(), setQ(''))}>
          ✕
        </button>
      </label>
      {sel && (
        <div className="selbar">
          <b>已選 {sel.size} 個</b>
          <button
            onClick={() =>
              setSel(
                allPicked
                  ? new Set([...sel].filter((id) => !selectable.some((t) => t.id === id)))
                  : new Set([...sel, ...selectable.map((t) => t.id)]),
              )
            }
          >
            {allPicked ? '全不選' : '全選'}
          </button>
          <button onClick={() => setSel(null)}>完成</button>
        </div>
      )}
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
          const waiting = s.waitingThreads.get(t.id);
          return (
            <div key={t.id}>
              {head}
              <div
                className={
                  'th' +
                  (t.id === s.current ? ' cur' : '') +
                  (s.runningThreads.has(t.id) ? ' running' : '') +
                  (waiting ? ' waiting' : '') +
                  (sel?.has(t.id) ? ' picked' : '')
                }
                {...(sel && !t.pending ? { role: 'checkbox', 'aria-checked': sel.has(t.id) } : {})}
                onClick={() => (sel ? !t.pending && toggle(t.id) : s.openThread(t.id))}
                onContextMenu={(e) => {
                  if (t.pending || sel) return;
                  setCtx(t);
                  cm.openAt(e);
                }}
              >
                {sel && <i className="tk" />}
                <span className="tt">
                  <b>
                    {/* 任務執行開的對話：前面一個任務圖示（07 §5.9 ③、UI-06） */}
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
                  {/* 在等你（別的對話也看得到，全面檢查）：小字換成橘色的狀態，右邊是回答裡那一步的圖示 */}
                  {waiting ? (
                    <small className="warnt">{waiting}</small>
                  ) : (
                    <small>{pending ? '正在產生標題…' : t.preview}</small>
                  )}
                </span>
                {waiting ? (
                  <i className="run wait" title={waiting}>
                    <IcStepWait />
                  </i>
                ) : (
                  <i className="run" title="回答中" />
                )}
              </div>
            </div>
          );
        })}
      </div>
      {sel && (
        <button className="selfoot" disabled={!sel.size} onClick={() => setDel(list.filter((t) => sel.has(t.id)))}>
          {sel.size ? `刪除 ${sel.size} 個對話…` : '刪除對話…'}
        </button>
      )}
      {/* 側欄只在對話頁顯示（設定頁有自己的側欄），所以只會是「打開設定」（全面檢查 04-38） */}
      <button className="foot" onClick={s.openSettings}>
        <IcGear />
        設定
      </button>

      {/* 右鍵選單：資訊、重新命名、刪除（作用在按右鍵的那個對話，不切換過去） */}
      <Menu m={cm} className="menu cmenu">
        {ctx && (
          <>
            <div className="minfo">
              <b>{ctx.model ?? '—'}</b>
              <small>
                {ctx.provider ?? ''} · 建立於 {fmtTaskTime(ctx.createdAt)}
              </small>
            </div>
            <div className="msep" />
            <div
              className="mi"
              onClick={() => {
                setRen({ t: ctx, v: ctx.title });
                cm.close();
              }}
            >
              <IcPencil />
              重新命名
            </div>
            <div
              className="mi"
              onClick={() => {
                setSel(new Set([ctx.id]));
                cm.close();
              }}
            >
              <IcSelect />
              選取…
            </div>
            <div
              className="mi danger"
              onClick={() => {
                setDel([ctx]);
                cm.close();
              }}
            >
              <IcTrash />
              刪除對話…
            </div>
          </>
        )}
      </Menu>

      <Alert open={!!ren} onClose={() => setRen(null)} className="ren" role="dialog" label="重新命名對話">
        <b>重新命名對話</b>
        {/* 打開時焦點在輸入框（第一個能操作的），全選目前的名稱 */}
        <input
          maxLength={40}
          aria-label="對話標題"
          value={ren?.v ?? ''}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => ren && setRen({ ...ren, v: e.target.value })}
          onKeyDown={(e) => e.key === 'Enter' && void saveRename()}
        />
        <div className="row">
          <button onClick={() => setRen(null)}>取消</button>
          <button className="pri" disabled={!ren?.v.trim()} onClick={() => void saveRename()}>
            儲存
          </button>
        </div>
      </Alert>

      <Confirm
        open={!!del}
        onClose={() => setDel(null)}
        title={del && del.length > 1 ? `刪除 ${del.length} 個對話？` : `刪除「${del?.[0]?.title ?? ''}」？`}
        text="對話內容和附件都會刪除，無法復原。"
        onConfirm={() => del && deleteNow(del)}
      />
    </aside>
  );
}
