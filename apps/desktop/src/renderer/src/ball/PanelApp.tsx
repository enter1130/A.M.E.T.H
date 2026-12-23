// 懸浮球的小面板（10 §7、UI-05；09 §18：自己一個視窗）：標題列（個人檔案、目前對話的標題、＋新對話）、目前的對話、送不出的提示、輸入膠囊、附件清單
// 開關由 Main 決定（09 §20）：Main 放好位置、顯示視窗、送「展開」（帶編號），這裡畫好就回報 panel.ready；
// 收起：Main 送「收起」，淡出播完回報 panel.closed，Main 才藏起視窗。Esc、點到別的地方只是請 Main 收起（panel.requestClose）
import { useEffect, useRef, useState } from 'react';
import { getApi } from '@projecta/shared';
import { useChatBox } from '../components/ChatBox';
import { systemDialogOpen } from '../components/systemDialog';
import { IcDown, IcPerson, IcPlus } from '../components/icons';
import { ProfileMenu, useAccent } from '../components/Profiles';
import { menuOpen, useMenu } from '../components/Menu';
import { useAppState, type AppState } from '../state';

const api = getApi();
/** 收起動畫（彈性伸展反過來）播完，Main 才把視窗藏起來 */
const CLOSE_MS = 450;

export function PanelApp() {
  // 小面板沒有設定頁：要換到設定頁、新增個人檔案的（「前往設定」、個人檔案選單）都交給主視窗，到同一頁（UI-38 ④）
  const s: AppState = {
    ...useAppState(),
    setView: (v) =>
      void api.app.openMainWindow(v.page === 'settings' ? { page: 'settings', cat: v.cat } : { page: 'chat' }),
    newProfile: () => void api.app.openMainWindow({ newProfile: true }),
  };
  useAccent(s.profile?.color);
  const [open, setOpen] = useState(false);
  /** 球在螢幕上半部：往下展開；在左半邊：往右展開 */
  const [up, setUp] = useState(false);
  const [lt, setLt] = useState(false);
  const pm = useMenu();
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);

  /** Main 說收起：淡出播完回報（instant：不播，Main 已經藏起視窗） */
  const close = (seq: number, instant: boolean) => {
    if (closing.current) clearTimeout(closing.current);
    closing.current = null;
    setOpen(false);
    pm.close();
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
      setTimeout(() => latest.current.box.inRef.current?.focus(), 350);
    });
    const offFiles = api.panel.onFiles((files) => latest.current.box.addChecked(files));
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
      // 選單開著時 Esc 只關選單（瀏覽器關）；輸入法選字中的 Esc 是取消選字（UI-38 ⑤）
      if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229) return;
      // 在任何輸入欄裡（輸入欄自己處理；卡片裡的欄位按 Esc 不停止整個回答，全面檢查 08C-17）、選單開著時不做
      const t = e.target as HTMLElement;
      if (t.isContentEditable || ['TEXTAREA', 'INPUT', 'SELECT'].includes(t.tagName) || menuOpen()) return;
      if (box.busyRun) s.stop(box.busyRun.runId);
      else requestClose();
    };
    // 視窗失去焦點（點到別的 App、桌面、主視窗）：收起；系統的視窗（選附件、另存新檔）開著時不算。
    // 點球不會讓這裡失去焦點（球的視窗不搶焦點，spikes/19），點球由球決定收起
    const blur = () => {
      if (!systemDialogOpen()) requestClose();
    };
    window.addEventListener('keydown', key);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('blur', blur);
    };
  }, [open, box.busyRun]);

  return (
    <div className={['fb', 'pw', open ? 'on' : '', up ? 'up' : '', lt ? 'lt' : ''].filter(Boolean).join(' ')}>
      <div className="stack" aria-hidden={!open}>
        <div className="pnl">
          <div className="phd">
            <button
              className="ibtn"
              aria-label={`切換個人檔案（目前：${s.profile?.name ?? ''}）`}
              title={`切換個人檔案（目前：${s.profile?.name ?? ''}）`}
              {...pm.trigger}
            >
              <IcPerson />
            </button>
            <b>{s.threadTitle(s.current)}</b>
            <button className="ibtn" aria-label="新對話" title="新對話" onClick={s.newChat}>
              <IcPlus />
            </button>
            <ProfileMenu s={s} m={pm} />
          </div>
          <div className="pmsgs" ref={box.msgsRef} onScroll={box.onScroll}>
            {box.messages(<div className="hi2">{box.helloText}</div>)}
          </div>
          {/* 捲到最新：跟主視窗同一個按鈕（全面檢查） */}
          <button
            className={'tobot' + (box.atBottom ? '' : ' on')}
            aria-label="捲到最新訊息"
            title="捲到最新訊息"
            onClick={() => box.msgsRef.current?.scrollTo({ top: box.msgsRef.current.scrollHeight, behavior: 'smooth' })}
          >
            <IcDown />
          </button>
          {box.agstEl}
        </div>
        {box.composer}
        {box.attpop}
      </div>
    </div>
  );
}
