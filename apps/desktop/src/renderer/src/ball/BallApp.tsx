// 懸浮球（提案-懸浮球 §1、§3、§4、§5；09 §10 的 6a）：球本身、10 種動畫、點穿、拖曳、偷看、右鍵選單、拖檔案進來
// 小面板在 6b
import { useEffect, useRef, useState } from 'react';
import { attachmentKind, getApi } from '@projecta/shared';
import { useAccent } from '../components/Profiles';
import { STATES, type BallState } from './fx';
import { AgentMood, ONCE } from './mood';

const api = getApi();
/** 球的中心（視窗座標；視窗 300×300，球在正中間）、半徑（球 60px，多一點點比較好點） */
const CX = 150,
  CY = 150,
  HIT_R = 32;
/** 吸入檔案：播到張嘴吸氣那一刻（3.4 秒的 62%）停住 */
const INHALE_HOLD_MS = 2_100;
const INHALE_MS = 3_400;
const REJECT_MS = 2_400;

const onBall = (x: number, y: number) => Math.hypot(x - CX, y - CY) <= HIT_R;

export function BallApp() {
  const [mood, setMood] = useState<'idle' | 'work' | 'confirm'>('idle');
  /** 播一輪的動畫（完成、失敗）、拖檔案的動畫：蓋過 mood */
  const [once, setOnce] = useState<BallState | null>(null);
  const [alerting, setAlerting] = useState(false);
  const [hold, setHold] = useState(false);
  const [peek, setPeek] = useState<'left' | 'right' | null>(null);
  const [land, setLand] = useState(false);
  // 一開始就是「出現」：視窗還藏著時看不到；Main 在頁面載入好之前送的「出現」可能收不到（n：每次重新播）
  // 出現的動畫播完要拿掉（不然球換狀態重畫時又滾一次，使用者錄到的「左右橫移」，2026-11-27）
  const [show, setShow] = useState<{ cls: 'appear' | 'vanish' | 'gone' | ''; from: 'left' | 'right'; n: number }>({
    cls: 'appear',
    from: window.screenX + CX < screen.availWidth / 2 ? 'left' : 'right',
    n: 0,
  });
  const [menu, setMenu] = useState<{ down: boolean; left: boolean } | null>(null);
  const [press, setPress] = useState(false);
  /** 按住球：抓起來（壓一下再提著）；放開：回彈（land） */
  const [dragging, setDragging] = useState(false);
  /** 放下：輕壓一下站穩 */
  const [drop, setDrop] = useState(false);
  const [grab, setGrab] = useState(false);
  /** 拖進來、收下的檔案（6b 放進小面板的附件球） */
  const [received, setReceived] = useState<string[]>([]);
  const [color, setColor] = useState<Parameters<typeof useAccent>[0]>();
  useAccent(color);

  const moodRef = useRef(new AgentMood());
  const onceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const interactive = useRef(false);
  const dropping = useRef(false);

  const playOnce = (s: BallState, ms: number) => {
    if (onceTimer.current) clearTimeout(onceTimer.current);
    setOnce(s);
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
    const offStatus = api.app.onAgentStatus((s) => {
      if (s !== 'running') {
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
    // 訂閱之前 Main 送的會漏掉：問一次目前的狀態
    api.ball.getState().then(
      (st) => {
        setPeek(st.peek);
        setAlerting(st.alert);
      },
      () => {},
    );
    const offShow = api.ball.onShow(({ visible, from }) => {
      setShow((p) => ({ cls: visible ? 'appear' : 'vanish', from, n: p.n + 1 }));
      if (visible) {
        setTimeout(() => setShow((p) => (p.cls === 'appear' ? { ...p, cls: '' } : p)), 1_300);
      }
      if (!visible)
        setTimeout(() => {
          setShow((p) => ({ cls: 'gone', from, n: p.n }));
          void api.ball.hidden();
        }, 1_300);
    });
    // 選單的強調色跟著目前的個人檔案
    const loadColor = () =>
      api.profiles.getCurrent().then(
        (p) => setColor(p.color),
        () => {},
      );
    void loadColor();
    const offProf = api.profiles.onChanged(() => void loadColor());
    return () => {
      offEv();
      offStatus();
      offPeek();
      offAlert();
      offShow();
      offProf();
    };
  }, []);

  // ---- 點穿：游標在球（或選單）上才接收滑鼠（spikes/01：拖檔案時也要判斷） ----
  const setInteractive = (on: boolean) => {
    if (interactive.current === on) return;
    interactive.current = on;
    void api.ball.setInteractive(on);
  };
  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (dragging) return;
      setInteractive(onBall(e.clientX, e.clientY) || overMenu(e.clientX, e.clientY));
    };
    window.addEventListener('mousemove', move);
    return () => window.removeEventListener('mousemove', move);
  }, [dragging, menu]);
  const overMenu = (x: number, y: number) => {
    const r = menuRef.current?.getBoundingClientRect();
    return !!r && x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
  };

  // ---- 右鍵選單：開啟主頁面、新對話、設定（提案 §5）；開著時才取得焦點，點別的地方就收起 ----
  const closeMenu = () => {
    setMenu(null);
    void api.ball.setFocusable(false);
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
    const down =
      window.screenY + CY < screen.availHeight / 2 + ((screen as unknown as { availTop?: number }).availTop ?? 0);
    const left =
      window.screenX + CX < screen.availWidth / 2 + ((screen as unknown as { availLeft?: number }).availLeft ?? 0);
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

  // ---- 拖曳和點擊：按住移動超過 4px 才算拖曳（Main 跟著游標移動視窗） ----
  const down = useRef<{ x: number; y: number; started: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !onBall(e.clientX, e.clientY)) return;
    (e.target as Element).setPointerCapture(e.pointerId);
    down.current = { x: e.screenX, y: e.screenY, started: false };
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
      setDragging(true);
      void api.ball.dragStart();
    }
  };
  const onPointerUp = async () => {
    const d = down.current;
    down.current = null;
    if (!d) return;
    // 放開：落地回彈、笑眼一下（點一下沒拖也一樣，因為已經提起來了）
    setGrab(false);
    setDrop(true);
    setTimeout(() => setDrop(false), 830);
    if (d.started) {
      setDragging(false);
      await api.ball.dragEnd();
      return;
    }
    // 點一下：正在跳（提醒到點）→ 停下來、切到那個提醒的對話；小面板在 6b
    if (alerting) void api.ball.alertClicked();
  };

  // ---- 拖檔案到球上（§3）：支援的 → 吸入、停在吸氣，放開吞下；不支援的 → 搖頭 ----
  const SUPPORTED_MIME = /^(image\/(png|jpe?g|webp|gif)|application\/pdf|application\/json|text\/.*)$/;
  const looksUnsupported = (dt: DataTransfer) =>
    [...dt.items].some(
      (i) => i.kind === 'file' && i.type && !SUPPORTED_MIME.test(i.type) && i.type !== 'application/vnd.ms-excel',
    );
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const over = (e: DragEvent) => {
      const hit = onBall(e.clientX, e.clientY);
      setInteractive(hit);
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
    const drop = (e: DragEvent) => {
      e.preventDefault();
      if (holdTimer.current) clearTimeout(holdTimer.current);
      const files = [...(e.dataTransfer?.files ?? [])];
      const paths = files.map((f) => api.app.pathForFile(f)).filter((p) => p && attachmentKind(p));
      if (!paths.length) {
        setHold(false);
        playOnce('reject', REJECT_MS);
        return;
      }
      setReceived((r) => [...r, ...paths]);
      // 接著播完「吞下、回彈成笑眼」
      dropping.current = true;
      setHold(false);
      const left = hold ? INHALE_MS - INHALE_HOLD_MS : INHALE_MS;
      onceTimer.current = setTimeout(() => {
        dropping.current = false;
        setOnce(null);
      }, left);
    };
    const out = (e: DragEvent) => !e.relatedTarget && leave();
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', out);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', out);
      window.removeEventListener('drop', drop);
    };
  }, [once, hold]);

  const state: BallState = alerting ? 'alert' : (once ?? mood);
  const st = STATES[state];
  const wrap = [
    show.cls,
    show.from === 'left' ? 'from-left' : '',
    peek ? `peek-${peek}` : '',
    land ? 'land' : '',
    press ? 'press' : '',
    drop ? 'putdown' : '',
    grab ? 'held' : '',
    hold ? 'hold' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={wrap}
      style={{
        width: '100%',
        height: '100%',
      }}
      data-state={state}
      data-received={received.length}
      onContextMenu={(e) => {
        e.preventDefault();
        if (onBall(e.clientX, e.clientY)) openMenu();
      }}
      onMouseDown={(e) => menu && !overMenu(e.clientX, e.clientY) && !onBall(e.clientX, e.clientY) && closeMenu()}
    >
      <div
        key={show.n}
        className="stagebox"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={() => void onPointerUp()}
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
          <div className="mi" role="menuitem" onClick={() => pick(() => api.threads.setCurrent(null))}>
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
