// 懸浮球（提案-懸浮球 §1、§3、§4、§5；09 §10、§18）：球本身、10 種動畫、點穿、拖曳、偷看、拖檔案進來
// 小面板是另一個視窗（PanelApp.tsx），右鍵選單用系統的（09 §18 決定 ②③）；點球、右鍵、拖進來的檔案都交給 Main
import { useEffect, useRef, useState } from 'react';
import { attachmentKind, getApi } from '@projecta/shared';
import { useAccent } from '../components/Profiles';
import { useAppState } from '../state';
import { STATES, type BallState } from './fx';
import { AgentMood, ONCE } from './mood';

const api = getApi();
/** 球的中心在視窗裡的位置：視窗固定 360×200、球在正中間（ball-geometry.ts BALL_WIN） */
const C = { x: 180, y: 100 };
/** 吸入檔案：播到張嘴吸氣那一刻（3.4 秒的 62%）停住 */
const INHALE_HOLD_MS = 2_100;
const INHALE_MS = 3_400;
const REJECT_MS = 2_400;
/** 紙飛機射出那一段（animations.html 輸入中動畫的 72%～98%） */
const SHOOT_MS = 1_100;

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
    from: window.screenX + C.x < screen.availWidth / 2 ? 'left' : 'right',
    n: 0,
  });
  const [press, setPress] = useState(false);
  /** 按住球：抓起來（壓一下再提著）；放開：回彈（putdown，mockup 懸浮球-06 的 C） */
  const [dragging, setDragging] = useState(false);
  const [drop, setDrop] = useState(false);
  const [grab, setGrab] = useState(false);
  /** 小面板（另一個視窗）：開著、有字還沒送出（打字中）；展開 / 收起時球壓一下；送出時射出 */
  const [panel, setPanel] = useState({ open: false, typing: false });
  const [sq, setSq] = useState(false);
  const [shoot, setShoot] = useState(false);

  const moodRef = useRef(new AgentMood());
  const onceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const interactive = useRef(false);
  const dropping = useRef(false);
  const sentRef = useRef(0);

  const onBall = (x: number, y: number) => Math.hypot(x - C.x, y - C.y) <= 32;

  const squash = () => {
    setSq(true);
    setTimeout(() => setSq(false), 450);
  };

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
    // 小面板的狀態：展開 / 收起時壓一下；送出一次射出一次
    const offPanel = api.ball.onPanel((p) => {
      setPanel((prev) => {
        if (prev.open !== p.open) squash();
        return { open: p.open, typing: p.typing };
      });
      if (p.sent > sentRef.current) {
        setShoot(true);
        setTimeout(() => setShoot(false), SHOOT_MS);
      }
      sentRef.current = p.sent;
    });
    // 訂閱之前 Main 送的會漏掉：問一次目前的狀態
    api.ball.getState().then(
      (st) => {
        setPeek(st.peek);
        setAlerting(st.alert);
        setPanel((p) => ({ ...p, open: st.panel }));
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
      offPanel();
    };
  }, []);

  // ---- 點穿：游標在球上才接收滑鼠（spikes/01：拖檔案時也要判斷） ----
  const setInteractive = (on: boolean) => {
    if (interactive.current === on) return;
    interactive.current = on;
    void api.ball.setInteractive(on);
  };
  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (dragging) return;
      setInteractive(onBall(e.clientX, e.clientY));
    };
    window.addEventListener('mousemove', move);
    return () => window.removeEventListener('mousemove', move);
  }, [dragging]);

  // ---- 拖曳和點擊：按住移動超過 4px 才算拖曳（Main 跟著游標移動視窗；小面板開著就先收起） ----
  const down = useRef<{ x: number; y: number; started: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !onBall(e.clientX, e.clientY)) return;
    // 抓住外層（不會因為換狀態重畫而不見），不然拖到一半就失去滑鼠
    e.currentTarget.setPointerCapture(e.pointerId);
    down.current = { x: e.screenX, y: e.screenY, started: false };
    if (panel.open) return;
    // 一按下就抓起來（mockup 懸浮球-06 的 C）：壓一下、提起來、眼睛睜大；按住時一直提著
    setDrop(false);
    setGrab(true);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = down.current;
    if (!d) return;
    if (!d.started && Math.hypot(e.screenX - d.x, e.screenY - d.y) > 4) {
      d.started = true;
      setDrop(false);
      setGrab(true);
      setDragging(true);
      void api.ball.dragStart();
    }
  };
  const onPointerUp = async () => {
    const d = down.current;
    down.current = null;
    if (!d) return;
    if (!panel.open || d.started) {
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
    if (alerting) await api.ball.alertClicked();
    else await api.ball.togglePanel();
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
      // 接著播完「吞下、回彈成笑眼」，再請 Main 展開小面板、放進附件球
      dropping.current = true;
      setHold(false);
      const left = hold ? INHALE_MS - INHALE_HOLD_MS : INHALE_MS;
      onceTimer.current = setTimeout(() => {
        dropping.current = false;
        setOnce(null);
        void api.ball.dropFiles(paths);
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
  }, [once, hold]);

  // 球的狀態：提醒到點 > 播一輪的 > 送出（紙飛機射出）> 回答的狀態 > 小面板有字還沒送出（紙飛機繞圈）> 待機
  const state: BallState = alerting
    ? 'alert'
    : (once ?? (shoot ? 'shoot' : mood !== 'idle' ? mood : panel.typing ? 'typing' : 'idle'));
  const st = STATES[state];
  const wrap = [
    'fb',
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
      style={{ width: '100%', height: '100%' }}
      data-state={state}
      onContextMenu={(e) => {
        e.preventDefault();
        if (!onBall(e.clientX, e.clientY)) return;
        // 右鍵：壓一下，系統的右鍵選單（09 §18 決定 ②）
        setPress(true);
        setTimeout(() => setPress(false), 360);
        void api.ball.menu();
      }}
    >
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
    </div>
  );
}
