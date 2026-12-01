// 懸浮球的小面板（10 §7、UI-05；09 §18：自己一個視窗）：標題列（個人檔案、目前對話的標題、＋新對話）、目前的對話、送不出的提示、輸入膠囊、附件清單
// 開關由 Main 決定（09 §20）：Main 放好位置、顯示視窗、送「展開」（帶編號），這裡畫好就回報 panel.ready；
// 收起：Main 送「收起」，淡出播完回報 panel.closed，Main 才藏起視窗。Esc、點到別的地方只是請 Main 收起（panel.requestClose）
import { useEffect, useRef, useState } from 'react';
import { getApi } from '@projecta/shared';
import { useChatBox } from '../components/Chat';
import { IcPerson, IcPlus } from '../components/icons';
import { ProfileMenu, useAccent } from '../components/Profiles';
import { useAppState } from '../state';

const api = getApi();
/** 收起動畫（彈性伸展反過來）播完，Main 才把視窗藏起來 */
const CLOSE_MS = 450;
const basename = (p: string) => p.split(/[\\/]/).pop() ?? p;

export function PanelApp() {
  const s = useAppState();
  useAccent(s.profile?.color);
  const [open, setOpen] = useState(false);
  /** 球在螢幕上半部：往下展開；在左半邊：往右展開 */
  const [up, setUp] = useState(false);
  const [lt, setLt] = useState(false);
  const [pm, setPm] = useState(false);
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Main 說收起：淡出播完回報（instant：不播，Main 已經藏起視窗） */
  const close = (seq: number, instant: boolean) => {
    if (closing.current) clearTimeout(closing.current);
    closing.current = null;
    setOpen(false);
    setPm(false);
    if (instant) return;
    closing.current = setTimeout(() => {
      closing.current = null;
      void api.panel.closed(seq);
    }, CLOSE_MS);
  };
  /** 請 Main 收起（Esc、點到別的地方） */
  const requestClose = () => void api.panel.requestClose();

  const box = useChatBox(s, {
    panel: true,
    onIdleEscape: requestClose,
    // 送出：球播紙飛機射出
    onSent: () => void api.panel.setState({ sent: true }),
    onOpenSettings: () => void api.app.openMainWindow('settings'),
  });
  // Main 送來的事件是先註冊好的：讀最新的 s、box 要用 ref
  const latest = useRef({ s, box });
  latest.current = { s, box };

  // ---- Main：展開（往哪邊）、收起、拖到球上的檔案 ----
  useEffect(() => {
    const offOpen = api.panel.onOpen((o) => {
      if (!o.open) return close(o.seq, o.instant);
      if (closing.current) clearTimeout(closing.current);
      closing.current = null;
      setUp(o.up);
      setLt(o.left);
      setOpen(true);
      // 畫好下一格再回報（Main 收到才算展開，09 §20 #1）
      requestAnimationFrame(() => requestAnimationFrame(() => void api.panel.ready(o.seq)));
      // 設定可能在主視窗改過（例如剛設定好 LLM）：展開時重讀
      void latest.current.s.refreshConfig();
      setTimeout(() => latest.current.box.inRef.current?.focus(), 350);
    });
    const offFiles = api.panel.onFiles((paths) =>
      latest.current.box.addPicked(paths.map((p) => ({ path: p, name: basename(p), size: 0 }))),
    );
    return () => {
      offOpen();
      offFiles();
    };
  }, []);

  // ---- 有字還沒送出：球播「打字中」（紙飛機繞圈） ----
  const typing = open && !!box.text.trim() && !box.busy;
  useEffect(() => {
    void api.panel.setState({ typing });
  }, [typing]);

  // ---- 沒有在輸入欄時按 Esc → 回答中是停止，沒有在回答就收起（10 §7）；點到別的地方就收起，回答在背景繼續 ----
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target as HTMLElement).tagName === 'TEXTAREA') return;
      if (pm) return setPm(false);
      if (box.busyRun) s.stop(box.busyRun.runId);
      else requestClose();
    };
    const clickOut = (e: MouseEvent) => {
      if (pm && !(e.target as HTMLElement).closest('.phd')) setPm(false);
    };
    // 視窗失去焦點（點到別的 App、桌面、主視窗）：收起；選附件的系統視窗開著時不算。
    // 點球不會讓這裡失去焦點（球的視窗不搶焦點，spikes/19），點球由球決定收起
    const blur = () => {
      if (!box.picking.current) requestClose();
    };
    window.addEventListener('keydown', key);
    document.addEventListener('click', clickOut);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', key);
      document.removeEventListener('click', clickOut);
      window.removeEventListener('blur', blur);
    };
  }, [open, pm, box.busyRun]);

  return (
    <div className={['fb', 'pw', open ? 'on' : '', up ? 'up' : '', lt ? 'lt' : ''].filter(Boolean).join(' ')}>
      <div className="stack" aria-hidden={!open}>
        <div className="pnl">
          <div className="phd">
            <button
              className="ibtn"
              aria-label={`切換個人檔案（目前：${s.profile?.name ?? ''}）`}
              title={`切換個人檔案（目前：${s.profile?.name ?? ''}）`}
              onClick={(e) => {
                e.stopPropagation();
                setPm((v) => !v);
              }}
            >
              <IcPerson />
            </button>
            <b>{s.threadTitle(s.current)}</b>
            <button className="ibtn" aria-label="新對話" title="新對話" onClick={s.newChat}>
              <IcPlus />
            </button>
            <ProfileMenu
              s={{
                ...s,
                // 小面板沒有設定頁：「新增 / 管理個人檔案」打開主視窗的設定
                setView: (v) =>
                  typeof v !== 'function' && v.page === 'settings' && void api.app.openMainWindow('settings'),
              }}
              open={pm}
              onClose={() => setPm(false)}
            />
          </div>
          <div className="pmsgs" ref={box.msgsRef} onScroll={box.onScroll}>
            {box.messages(<div className="hi2">{box.helloText}</div>)}
          </div>
          {box.agstEl}
        </div>
        {box.composer}
        {box.attpop}
      </div>
    </div>
  );
}
