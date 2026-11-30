// 懸浮球（提案-懸浮球 §1、§3、§4、§5；09 §10 的 6a、6b）：球本身、10 種動畫、點穿、拖曳、偷看、右鍵選單、拖檔案進來、小面板
import { useEffect, useRef, useState } from 'react';
import { attachmentKind, getApi } from '@projecta/shared';
import { useChatBox } from '../components/Chat';
import { IcPerson, IcPlus } from '../components/icons';
import { ProfileMenu, useAccent } from '../components/Profiles';
import { useAppState } from '../state';
import { STATES, type BallState } from './fx';
import { AgentMood, ONCE } from './mood';

const api = getApi();
/** 球的中心在視窗裡的位置：Main 算好送來（ball-geometry.ts layoutFor；視窗一定放在螢幕裡，球不一定在正中間）；還沒收到前先當正中間 */
const START = { x: 450, y: 450 };
/** 吸入檔案：播到張嘴吸氣那一刻（3.4 秒的 62%）停住 */
const INHALE_HOLD_MS = 2_100;
const INHALE_MS = 3_400;
const REJECT_MS = 2_400;
/** 收起動畫（彈性伸展反過來）播完，Main 才把視窗縮回 */
const CLOSE_MS = 450;
/** 紙飛機射出那一段（animations.html 輸入中動畫的 72%～98%） */
const SHOOT_MS = 1_100;
const basename = (p: string) => p.split(/[\\/]/).pop() ?? p;

export function BallApp() {
  const s = useAppState();
  useAccent(s.profile?.color);

  const [mood, setMood] = useState<'idle' | 'work' | 'confirm'>('idle');
  /** 播一輪的動畫（完成、失敗）、拖檔案的動畫：蓋過 mood */
  const [once, setOnce] = useState<BallState | null>(null);
  const [alerting, setAlerting] = useState(false);
  const [hold, setHold] = useState(false);
  const [peek, setPeek] = useState<'left' | 'right' | null>(null);
  const [land, setLand] = useState(false);
  // 一開始就是「出現」：視窗還藏著時看不到；Main 在頁面載入好之前送的「出現」可能收不到（n：每次重新播）
  // 出現的動畫播完要拿掉（不然球換狀態重畫時又滾一次，使用者錄到的「左右橫移」，2026-11-27）
  const showSeq = useRef(0);
  const [show, setShow] = useState<{ cls: 'appear' | 'vanish' | 'gone' | ''; from: 'left' | 'right'; n: number }>({
    cls: 'appear',
    from: window.screenX + START.x < screen.availWidth / 2 ? 'left' : 'right',
    n: 0,
  });
  const [menu, setMenu] = useState<{ down: boolean; left: boolean } | null>(null);
  const [press, setPress] = useState(false);
  /** 按住球：抓起來（壓一下再提著）；放開：回彈（putdown，mockup 懸浮球-06 的 C） */
  const [dragging, setDragging] = useState(false);
  const [drop, setDrop] = useState(false);
  const [grab, setGrab] = useState(false);
  /** 小面板（10 §7）：開著、往下展開（球在螢幕上半部）、展開 / 收起時球壓一下、個人檔案選單 */
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  /** 球在螢幕左半邊：面板往右展開 */
  const [lt, setLt] = useState(false);
  const [sq, setSq] = useState(false);
  const [pm, setPm] = useState(false);
  const [shoot, setShoot] = useState(false);
  const closing = useRef<ReturnType<typeof setTimeout> | null>(null);

  const moodRef = useRef(new AgentMood());
  const onceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const interactive = useRef(false);
  const dropping = useRef(false);

  // ---- 球在視窗裡的位置、點不點得到（球 60px，多 2px 比較好點） ----
  // 球的位置：畫面用 state；判斷游標在不在球上用 ref（滑鼠事件是先註冊好的，讀 state 會拿到舊的位置，2026-11-30 點不到球）
  const [at, setAtState] = useState(START);
  const atRef = useRef(START);
  const setAt = (p: { x: number; y: number }) => {
    atRef.current = p;
    setAtState(p);
  };
  const center = () => atRef.current;
  const onBall = (x: number, y: number) => Math.hypot(x - atRef.current.x, y - atRef.current.y) <= 32;

  const squash = () => {
    setSq(true);
    setTimeout(() => setSq(false), 450);
  };
  const openPanel = async () => {
    if (closing.current) clearTimeout(closing.current);
    closing.current = null;
    if (open) return;
    // 設定可能在主視窗改過（例如剛設定好 LLM）：展開時重讀
    void s.refreshConfig();
    const r = await api.ball.setPanel(true);
    setUp(r.up);
    setLt(r.left);
    setOpen(true);
    squash();
    setTimeout(() => box.inRef.current?.focus(), 350);
  };
  const closePanel = () => {
    if (!open) return;
    setOpen(false);
    setPm(false);
    squash();
    // 收起動畫播完再縮回視窗
    closing.current = setTimeout(() => {
      closing.current = null;
      void api.ball.setPanel(false);
      setInteractive(false);
    }, CLOSE_MS);
  };

  const box = useChatBox(s, {
    panel: true,
    onIdleEscape: closePanel,
    // 送出：紙飛機射出，接著是工作中
    onSent: () => {
      setShoot(true);
      setTimeout(() => setShoot(false), SHOOT_MS);
    },
    onOpenSettings: () => void api.app.openMainWindow('settings'),
  });

  const playOnce = (st: BallState, ms: number) => {
    if (onceTimer.current) clearTimeout(onceTimer.current);
    setOnce(st);
    onceTimer.current = setTimeout(() => setOnce(null), ms);
  };

  // ---- Main 和 Agent 的事件 ----
  // 一開始的「出現」播完也拿掉
  useEffect(() => {
    const t = setTimeout(() => setShow((p) => (p.cls === 'appear' && p.n === 0 ? { ...p, cls: '' } : p)), 1_300);
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const offEv = api.chat.onEvent((e) => {
      const r = moodRef.current.onEvent(e);
      setMood(moodRef.current.mood);
      if (r) playOnce(r, ONCE[r]);
    });
    const offStatus = api.app.onAgentStatus((st) => {
      if (st !== 'running') {
        moodRef.current.reset();
        setMood('idle');
      }
    });
    const offPeek = api.ball.onPeek((side) => {
      setPeek(side);
      if (!side) {
        setLand(true);
        setTimeout(() => setLand(false), 500);
      }
    });
    const offAlert = api.ball.onAlert(setAlerting);
    // 放開球後 Main 先把視窗設成透明再搬：球畫到新位置後（下一格畫面）才請 Main 顯示回來，不會閃
    const offAt = api.ball.onAt(({ x, y, ack }) => {
      setAt({ x, y });
      if (ack) requestAnimationFrame(() => requestAnimationFrame(() => void api.ball.atApplied()));
    });
    // 訂閱之前 Main 送的會漏掉：問一次目前的狀態
    api.ball.getState().then(
      (st) => {
        setPeek(st.peek);
        setAlerting(st.alert);
        setAt(st.at);
      },
      () => {},
    );
    const offShow = api.ball.onShow(({ visible, from }) => {
      // 第幾次出現 / 隱藏：隱藏動畫播完前又被叫出來（例如截圖、全螢幕很快結束），舊的「設成已消失」就不能再做
      // （2026-11-30 使用者截圖後球消失：視窗還在，球停在已消失）
      const seq = ++showSeq.current;
      setShow((p) => ({ cls: visible ? 'appear' : 'vanish', from, n: p.n + 1 }));
      if (visible) {
        setTimeout(() => setShow((p) => (p.cls === 'appear' ? { ...p, cls: '' } : p)), 1_300);
      }
      if (!visible)
        setTimeout(() => {
          if (showSeq.current !== seq) return;
          setShow((p) => ({ cls: 'gone', from, n: p.n }));
          void api.ball.hidden();
        }, 1_300);
    });
    return () => {
      offEv();
      offStatus();
      offPeek();
      offAlert();
      offShow();
      offAt();
    };
  }, []);

  // ---- 點穿：游標在球、小面板、選單上才接收滑鼠（spikes/01：拖檔案時也要判斷） ----
  const setInteractive = (on: boolean) => {
    if (interactive.current === on) return;
    interactive.current = on;
    void api.ball.setInteractive(on);
  };
  const overUi = (x: number, y: number) =>
    !!(document.elementFromPoint(x, y) as HTMLElement | null)?.closest('.pnl, .composer, .attpop, .bmenu, .pmenu');
  const overMenu = (x: number, y: number) => {
    const r = menuRef.current?.getBoundingClientRect();
    return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  };
  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (dragging) return;
      setInteractive(
        onBall(e.clientX, e.clientY) || overMenu(e.clientX, e.clientY) || (open && overUi(e.clientX, e.clientY)),
      );
    };
    window.addEventListener('mousemove', move);
    return () => window.removeEventListener('mousemove', move);
  }, [dragging, menu, open, up]);

  // ---- 小面板開著：沒有在輸入欄時按 Esc → 回答中是停止，沒有在回答就收起（10 §7）；點到別的地方就收起，回答在背景繼續（2026-11-30 改，原本 6b 決定 ③ 不收起） ----
  useEffect(() => {
    if (!open) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || (e.target as HTMLElement).tagName === 'TEXTAREA') return;
      if (pm) return setPm(false);
      if (box.busyRun) s.stop(box.busyRun.runId);
      else closePanel();
    };
    const clickOut = (e: MouseEvent) => {
      if (pm && !(e.target as HTMLElement).closest('.phd')) setPm(false);
    };
    // 視窗失去焦點（點到別的 App、桌面、主視窗）：收起；選附件的系統視窗開著時不算
    const blur = () => {
      if (!box.picking.current) closePanel();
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

  // ---- 右鍵選單：開啟主頁面、新對話、設定（提案 §5）；開著時才取得焦點，點別的地方就收起 ----
  const closeMenu = () => {
    setMenu(null);
    if (!open) void api.ball.setFocusable(false);
    setInteractive(false);
  };
  useEffect(() => {
    if (!menu) return;
    const blur = () => closeMenu();
    const key = (e: KeyboardEvent) => e.key === 'Escape' && closeMenu();
    window.addEventListener('blur', blur);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('blur', blur);
      window.removeEventListener('keydown', key);
    };
  }, [menu]);
  const openMenu = () => {
    // 球在螢幕上半部 → 往下展開；在右半 → 往左上長（畫面的左右以螢幕中線分）
    const c = center();
    const down =
      window.screenY + c.y < screen.availHeight / 2 + ((screen as unknown as { availTop?: number }).availTop ?? 0);
    const left =
      window.screenX + c.x < screen.availWidth / 2 + ((screen as unknown as { availLeft?: number }).availLeft ?? 0);
    setPress(true);
    setTimeout(() => setPress(false), 360);
    setMenu({ down, left });
    setInteractive(true);
    void api.ball.setFocusable(true);
  };
  const pick = (fn: () => unknown) => {
    closeMenu();
    void fn();
  };

  // ---- 拖曳和點擊：按住移動超過 4px 才算拖曳（Main 跟著游標移動視窗）；小面板開著時拖球：先收起面板再拖 ----
  const down = useRef<{ x: number; y: number; started: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !onBall(e.clientX, e.clientY)) return;
    // 抓住外層（不會因為換狀態重畫而不見），不然拖到一半就失去滑鼠
    e.currentTarget.setPointerCapture(e.pointerId);
    down.current = { x: e.screenX, y: e.screenY, started: false };
    if (open) return;
    // 一按下就抓起來（mockup 懸浮球-06 的 C）：壓一下、提起來、眼睛睜大；按住時一直提著
    setDrop(false);
    setGrab(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = down.current;
    if (!d) return;
    const dx = e.screenX - d.x;
    if (!d.started && Math.hypot(dx, e.screenY - d.y) > 4) {
      d.started = true;
      if (open) {
        // 小面板開著：直接收起（不等動畫），讓球可以拖
        if (closing.current) clearTimeout(closing.current);
        closing.current = null;
        setOpen(false);
        setPm(false);
        void api.ball.setPanel(false);
        setDrop(false);
        setGrab(true);
      }
      setDragging(true);
      void api.ball.dragStart();
    }
  };
  const onPointerUp = async () => {
    const d = down.current;
    down.current = null;
    if (!d) return;
    if (!open || d.started) {
      // 放開：落地回彈、笑眼一下（點一下沒拖也一樣，因為已經提起來了）
      setGrab(false);
      setDrop(true);
      setTimeout(() => setDrop(false), 830);
    }
    if (d.started) {
      setDragging(false);
      await api.ball.dragEnd();
      return;
    }
    // 點一下：正在跳（提醒到點）→ 停下來、展開小面板顯示那個提醒的對話；不然就展開 / 收起小面板
    if (alerting) {
      await api.ball.alertClicked();
      return void openPanel();
    }
    if (open) closePanel();
    else void openPanel();
  };

  // ---- 拖檔案到球上（§3）：支援的 → 吸入、停在吸氣，放開吞下 → 收進小面板的附件球（收著就展開，6b 決定 ②）；不支援的 → 搖頭 ----
  const SUPPORTED_MIME = /^(image\/(png|jpe?g|webp|gif)|application\/pdf|application\/json|text\/.*)$/;
  const looksUnsupported = (dt: DataTransfer) =>
    [...dt.items].some(
      (i) => i.kind === 'file' && i.type && !SUPPORTED_MIME.test(i.type) && i.type !== 'application/vnd.ms-excel',
    );
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const over = (e: DragEvent) => {
      const hit = onBall(e.clientX, e.clientY);
      setInteractive(hit || (open && overUi(e.clientX, e.clientY)));
      if (!hit) {
        if (!dropping.current && (once === 'inhale' || once === 'reject')) leave();
        return;
      }
      e.preventDefault();
      if (once === 'inhale' || once === 'reject') return;
      if (onceTimer.current) clearTimeout(onceTimer.current);
      if (e.dataTransfer && looksUnsupported(e.dataTransfer)) {
        if (e.dataTransfer) e.dataTransfer.dropEffect = 'none';
        setOnce('reject');
        onceTimer.current = setTimeout(() => setOnce(null), REJECT_MS);
        return;
      }
      setOnce('inhale');
      holdTimer.current = setTimeout(() => setHold(true), INHALE_HOLD_MS);
    };
    const leave = () => {
      if (holdTimer.current) clearTimeout(holdTimer.current);
      setHold(false);
      if (once === 'inhale') setOnce(null);
    };
    const onDrop = (e: DragEvent) => {
      if (!onBall(e.clientX, e.clientY)) return;
      e.preventDefault();
      if (holdTimer.current) clearTimeout(holdTimer.current);
      const files = [...(e.dataTransfer?.files ?? [])];
      const paths = files.map((f) => api.app.pathForFile(f)).filter((p) => p && attachmentKind(p));
      if (!paths.length) {
        setHold(false);
        playOnce('reject', REJECT_MS);
        return;
      }
      // 接著播完「吞下、回彈成笑眼」，再放進附件球、展開小面板
      dropping.current = true;
      setHold(false);
      const left = hold ? INHALE_MS - INHALE_HOLD_MS : INHALE_MS;
      onceTimer.current = setTimeout(() => {
        dropping.current = false;
        setOnce(null);
        box.addPicked(paths.map((p) => ({ path: p, name: basename(p), size: 0 })));
        void openPanel();
      }, left);
    };
    const out = (e: DragEvent) => !e.relatedTarget && leave();
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', out);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', out);
      window.removeEventListener('drop', onDrop);
    };
  }, [once, hold, open, up]);

  // 球的狀態：提醒到點 > 播一輪的 > 送出（紙飛機射出）> 回答的狀態 > 小面板有字還沒送出（紙飛機繞圈）> 待機
  const state: BallState = alerting
    ? 'alert'
    : (once ?? (shoot ? 'shoot' : mood !== 'idle' ? mood : open && box.text.trim() && !box.busy ? 'typing' : 'idle'));
  const st = STATES[state];
  const wrap = [
    'fb',
    open ? 'on' : '',
    up ? 'up' : '',
    lt ? 'lt' : '',
    show.cls,
    show.from === 'left' ? 'from-left' : '',
    peek ? `peek-${peek}` : '',
    land ? 'land' : '',
    press ? 'press' : '',
    drop ? 'putdown' : '',
    grab ? 'held' : '',
    hold ? 'hold' : '',
    sq ? 'sq' : '',
    shoot ? 'shoot' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={wrap}
      style={{ width: '100%', height: '100%', ['--bx' as string]: `${at.x}px`, ['--by' as string]: `${at.y}px` }}
      data-state={state}
      onContextMenu={(e) => {
        e.preventDefault();
        if (onBall(e.clientX, e.clientY)) openMenu();
      }}
      onMouseDown={(e) => menu && !overMenu(e.clientX, e.clientY) && !onBall(e.clientX, e.clientY) && closeMenu()}
    >
      {/* 小面板（10 §7、UI-05）：標題列（個人檔案、目前對話的標題、＋新對話）、目前的對話、送不出的提示、輸入膠囊、附件清單 */}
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
      <div
        key={show.n}
        className="stagebox"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => void onPointerUp()}
        // 沒收到「放開」就失去滑鼠（例如被別的視窗搶走）：當作放開，Main 才不會一直跟著游標（2026-11-27 使用者回報球黏著游標）
        onLostPointerCapture={() => down.current && void onPointerUp()}
      >
        {/* key：換狀態時重新開始動畫 */}
        <div key={state} className={'bot ' + st.cls}>
          <div className="shadow" />
          <div className="unit">
            <div className="body">
              <div className="hl" />
              <div className="face">
                <div className="eyewrap">
                  <div className="eyeset eyes">
                    <i />
                    <i />
                  </div>
                  <div className="eyeset cv">
                    <i />
                    <i />
                  </div>
                  <div className="eyeset hp">
                    <i />
                    <i />
                  </div>
                </div>
                <b className="mouth" />
                <b className="xm" />
                {st.face && <span dangerouslySetInnerHTML={{ __html: st.face }} />}
              </div>
            </div>
            <div className="fx" dangerouslySetInnerHTML={{ __html: st.fx }} />
          </div>
        </div>
      </div>
      {menu && (
        <div
          ref={menuRef}
          className={'menu on bmenu' + (menu.down ? ' down' : '') + (menu.left ? ' left' : '')}
          role="menu"
        >
          <div className="mi" role="menuitem" onClick={() => pick(() => api.app.openMainWindow('chat'))}>
            開啟主頁面
          </div>
          <div
            className="mi"
            role="menuitem"
            onClick={() =>
              pick(async () => {
                // 新對話：展開小面板，開一個新的對話（提案 §5）
                await api.threads.setCurrent(null);
                await openPanel();
              })
            }
          >
            新對話
          </div>
          <div className="mi" role="menuitem" onClick={() => pick(() => api.app.openMainWindow('settings'))}>
            設定
          </div>
        </div>
      )}
    </div>
  );
}
