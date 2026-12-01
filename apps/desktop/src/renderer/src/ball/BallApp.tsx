// 懸浮球（提案-懸浮球 §1、§3、§4、§5；09 §10、§18、§20）：球本身、10 種動畫、拖曳、拖檔案進來
// 狀態（偷看、提醒、小面板、出現 / 隱藏）全部由 Main 送來（ball.onView），這裡只照著畫；點穿由 Main 判斷游標（技術驗證 22）
// 小面板是另一個視窗（PanelApp.tsx），右鍵選單用系統的（09 §18 決定 ②③）；點球、右鍵、拖進來的檔案都交給 Main
import { useEffect, useRef, useState } from 'react';
import { attachmentKind, getApi, type BallView } from '@projecta/shared';
import { useAccent } from '../components/Profiles';
import { useAppState } from '../state';
import { STATES, type BallState } from './fx';
import { AgentMood, ONCE } from './mood';

const api = getApi();
/** 球的中心在視窗裡的位置：視窗固定 160×140（ball-geometry.ts BALL_WIN、BALL_IN_WIN） */
const C = { x: 80, y: 70 };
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
  const [hold, setHold] = useState(false);
  /** Main 送來的整份狀態 */
  const [v, setV] = useState<BallView>({
    peek: null,
    alert: false,
    panel: false,
    typing: false,
    sent: 0,
    show: { visible: false, from: 'right', n: 0 },
  });
  const [land, setLand] = useState(false);
  /** 出現 / 隱藏的動畫（show.n 變了才播；播完拿掉，不然球換狀態重畫時又滾一次，2026-11-27） */
  const [roll, setRoll] = useState<'appear' | 'vanish' | ''>('');
  const [press, setPress] = useState(false);
  /** 按住球：抓起來（壓一下再提著）；放開：回彈（putdown，mockup 懸浮球-06 的 C） */
  const [drop, setDrop] = useState(false);
  const [grab, setGrab] = useState(false);
  /** 小面板展開 / 收起時球壓一下；送出時射出 */
  const [sq, setSq] = useState(false);
  const [shoot, setShoot] = useState(false);

  const moodRef = useRef(new AgentMood());
  const onceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dropping = useRef(false);
  const prev = useRef<BallView | null>(null);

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
  /** Main 送來新的狀態：跟上一份比，該播的動畫播一下（落地、壓一下、射出、出現 / 隱藏） */
  const onView = (nv: BallView) => {
    const p = prev.current;
    prev.current = nv;
    setV(nv);
    if (!p) {
      if (nv.show.visible) playRoll('appear');
      return;
    }
    if (p.peek && !nv.peek) {
      setLand(true);
      setTimeout(() => setLand(false), 500);
    }
    if (p.panel !== nv.panel) squash();
    if (nv.sent > p.sent) {
      setShoot(true);
      setTimeout(() => setShoot(false), SHOOT_MS);
    }
    if (nv.show.n !== p.show.n) playRoll(nv.show.visible ? 'appear' : 'vanish');
  };
  const rollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playRoll = (r: 'appear' | 'vanish') => {
    if (rollTimer.current) clearTimeout(rollTimer.current);
    setRoll(r);
    // 出現播完拿掉；隱藏的最後一格留著（視窗接著被藏起來，下次出現會換掉）
    if (r === 'appear') rollTimer.current = setTimeout(() => setRoll(''), 1_300);
  };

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
    const offView = api.ball.onView(onView);
    // 訂閱之前 Main 送的會漏掉：問一次目前的狀態（頁面重新載入也是，09 §20 #3）
    api.ball.getView().then((nv) => !prev.current && onView(nv), () => {});
    return () => {
      offEv();
      offStatus();
      offView();
    };
  }, []);

  // ---- 拖曳和點擊：按住移動超過 4px 才算拖曳（Main 跟著游標移動視窗；小面板開著就先收起） ----
  const down = useRef<{ x: number; y: number; started: boolean } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !onBall(e.clientX, e.clientY)) return;
    // 抓住外層（不會因為換狀態重畫而不見），不然拖到一半就失去滑鼠
    e.currentTarget.setPointerCapture(e.pointerId);
    down.current = { x: e.screenX, y: e.screenY, started: false };
    void api.ball.press(true);
    if (v.panel) return;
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
      void api.ball.dragStart();
    }
  };
  const onPointerUp = async () => {
    const d = down.current;
    down.current = null;
    if (!d) return;
    void api.ball.press(false);
    if (!v.panel || d.started) {
      // 放開：落地回彈、笑眼一下（點一下沒拖也一樣，因為已經提起來了）
      setGrab(false);
      setDrop(true);
      setTimeout(() => setDrop(false), 830);
    }
    if (d.started) {
      await api.ball.dragEnd();
      return;
    }
    // 點一下：正在跳就停、切到那個提醒的對話、展開小面板；不然展開 / 收起小面板（Main 決定）
    await api.ball.click();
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
  const state: BallState = v.alert
    ? 'alert'
    : (once ?? (shoot ? 'shoot' : mood !== 'idle' ? mood : v.typing ? 'typing' : 'idle'));
  const st = STATES[state];
  const wrap = [
    'fb',
    roll,
    v.show.from === 'left' ? 'from-left' : '',
    v.peek ? `peek-${v.peek}` : '',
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
        key={v.show.n}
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
