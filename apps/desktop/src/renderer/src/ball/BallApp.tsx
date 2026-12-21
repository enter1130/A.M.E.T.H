// 懸浮球（提案-懸浮球 §1、§3、§4、§5；09 §10、§18、§20）：球本身、10 種動畫、拖曳、拖檔案進來
// 狀態（偷看、提醒、小面板、出現 / 隱藏）全部由 Main 送來（ball.onView），這裡只照著畫；點穿由 Main 判斷游標（技術驗證 22）
// 小面板是另一個視窗（PanelApp.tsx），右鍵選單用系統的（09 §18 決定 ②③）；點球、右鍵、拖進來的檔案都交給 Main
import { useEffect, useRef, useState } from 'react';
import { attachmentKind, dragTypeSupported, getApi, type BallSkin, type BallView } from '@projecta/shared';
import { skinClass, skinModule, useBallSkin } from '../ballSkin';
import { useAccent } from '../components/Profiles';
import { useBallProfile } from '../state';
import { STATES, type BallState } from './fx';
import { AgentMood, ONCE, type Mood } from './mood';
import { MS } from '../page';

const api = getApi();
/** 球的中心在視窗裡的位置：視窗固定 160×140（ball-geometry.ts BALL_WIN、BALL_IN_WIN） */
const C = { x: 80, y: 70 };
/** 吸入檔案（anim.css 的吸氣 3.4 秒）：播到張嘴吸氣那一刻（62%）停住；搖頭（anim.css 的 shake 2.4 秒） */
const INHALE_MS = 3_400;
const INHALE_HOLD_MS = 2_100;
const REJECT_MS = 2_400;
/** 紙飛機射出那一段（animations.html 輸入中動畫的 72%～98%） */
const SHOOT_MS = 1_100;

/**
 * 換角色的動畫：從哪個換到哪個、哪一種、播到哪一半、特效用哪個造型的（via）。
 * swallow：吸掉、吐出（a 吸、b 吐）；in：從白球換來，降下來套上；out：換回白球，飛走；morph：只閃一下；torii：鳥居升起、換好、沉回去
 */
interface Swap {
  from: BallSkin;
  to: BallSkin;
  kind: 'swallow' | 'in' | 'out' | 'morph' | 'torii';
  via: BallSkin | null;
  phase: 'a' | 'b';
}

/**
 * 從 from 換到 to 播哪一種動畫（看造型宣告的 swap）：
 * 有一邊是 swallow 就用它的、再來有一邊是 torii 就用它的（兩邊都是用換過去的那個）；白球換來的 ring 降下來、換回白球的 ring 飛走；其他只閃一下
 */
function swapKind(from: BallSkin, to: BallSkin): Pick<Swap, 'kind' | 'via'> {
  const swapOf = (sk: BallSkin) => skinModule(sk)?.swap;
  const eat = [to, from].find((sk) => swapOf(sk) === 'swallow');
  if (eat) return { kind: 'swallow', via: eat };
  const gate = [to, from].find((sk) => swapOf(sk) === 'torii');
  if (gate) return { kind: 'torii', via: gate };
  if (from === 'ball' && swapOf(to) === 'ring') return { kind: 'in', via: to };
  if (to === 'ball' && swapOf(from) === 'ring') return { kind: 'out', via: from };
  return { kind: 'morph', via: null };
}

export function BallApp() {
  const prof = useBallProfile();
  useAccent(prof.color);

  const [mood, setMood] = useState<Mood>('idle');
  /** 播一輪的動畫（完成、失敗）、拖檔案的動畫：蓋過 mood */
  const [once, setOnce] = useState<BallState | null>(null);
  const [hold, setHold] = useState(false);
  /** 助理無法啟動（連續當掉，不再自動重啟）：一直播「失敗」，重新啟動成功才停（UI-37 ③） */
  const [agentDown, setAgentDown] = useState(false);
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

  // ---- 角色（09 §22）：換了造型（出現條件、設定頁、重新載入）就播切換動畫；剛打開 App（還不知道角色）、球看不到、被抓著時直接換 ----
  const skin = useBallSkin();
  const [swap, setSwap] = useState<Swap | null>(null);
  /** 畫面上現在是哪個角色（null：還沒問到）；角色換了但動畫還沒開始的那一下，畫面維持舊的，不會閃一下新的 */
  const [shown, setShown] = useState<BallSkin | null>(null);
  const swapTimers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    const from = shown;
    if (!skin || from === skin) return;
    setShown(skin);
    swapTimers.current.forEach(clearTimeout);
    swapTimers.current = [];
    // 偷看中也播（主視窗開著時球都在偷看，打那句話最常是這時候；2026-12-02 使用者試用：原本偷看時不播，看起來像沒動畫）
    if (!from || !v.show.visible || grab) {
      setSwap(null);
      return;
    }
    const { kind, via } = swapKind(from, skin);
    setSwap({ from, to: skin, kind, via, phase: 'a' });
    if (kind === 'swallow')
      swapTimers.current.push(
        setTimeout(() => setSwap((w) => w && { ...w, phase: 'b' }), MS.swallow),
        setTimeout(() => setSwap(null), MS.swallow * 2),
      );
    else swapTimers.current.push(setTimeout(() => setSwap(null), kind === 'torii' ? MS.torii : MS.swap));
    // 只看角色換了沒；v、grab 用當下的值就好
  }, [skin]);
  useEffect(() => () => swapTimers.current.forEach(clearTimeout), []);

  const moodRef = useRef(new AgentMood());
  const onceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dropping = useRef(false);
  const prev = useRef<BallView | null>(null);

  const onBall = (x: number, y: number) => Math.hypot(x - C.x, y - C.y) <= 32;

  const squash = () => {
    setSq(true);
    setTimeout(() => setSq(false), MS.squash);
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
      setTimeout(() => setLand(false), MS.land);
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
    if (r === 'appear') rollTimer.current = setTimeout(() => setRoll(''), MS.roll);
  };

  useEffect(() => {
    const offEv = api.chat.onEvent((e) => {
      const r = moodRef.current.onEvent(e);
      setMood(moodRef.current.mood);
      if (r) playOnce(r, ONCE[r]);
    });
    const offStatus = api.app.onAgentStatus((st) => {
      setAgentDown(st === 'failed');
      if (st !== 'running') {
        moodRef.current.reset();
        setMood('idle');
      }
    });
    // 進行中的回答：球的視窗是後來才建立的（藏起來再出現、全螢幕回來、頁面當掉重新載入）也接得上，
    // 正在等你確認的照樣是「等待確認」（UI-37 ①，主視窗、小面板一樣用 chat.live 補）；先訂閱再補，同一個回答的 start 只算一次
    void api.chat.live().then(
      (list) => {
        for (const r of list) for (const e of r.events) moodRef.current.onEvent(e);
        setMood(moodRef.current.mood);
      },
      () => {},
    );
    const offView = api.ball.onView(onView);
    // 訂閱之前 Main 送的會漏掉：問一次目前的狀態（頁面重新載入也是，09 §20 #3）
    api.ball.getView().then(
      (nv) => !prev.current && onView(nv),
      () => {},
    );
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
      setTimeout(() => setDrop(false), MS.drop);
    }
    if (d.started) {
      await api.ball.dragEnd();
      return;
    }
    // 點一下：正在跳就停、切到那個提醒的對話、展開小面板；不然展開 / 收起小面板（Main 決定）
    await api.ball.click();
  };

  // ---- 拖檔案到球上（§3、UI-38 ③）：有一個收得下 → 吸入、停在吸氣，放開吞下 → 全部交給小面板（收著就展開，6b 決定 ②），
  //      收不下的由小面板在輸入欄上方說（跟主視窗拖進對話區同一套）；拖的是文字、沒設定模型、全部收不下 → 搖頭 ----
  // 拖著的時候瀏覽器只給類型、不給檔名：照 shared 的支援清單先猜（dragTypeSupported）；放開時再用檔名（attachmentKind）確定
  const llmReady = prof.llmReady;
  const refuse = (dt: DataTransfer) => {
    const files = [...dt.items].filter((i) => i.kind === 'file');
    return !llmReady || !files.length || !files.some((i) => dragTypeSupported(i.type));
  };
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
      if (e.dataTransfer && refuse(e.dataTransfer)) {
        e.dataTransfer.dropEffect = 'none';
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
      const paths = files.map((f) => api.app.pathForFile(f)).filter(Boolean);
      if (!llmReady || !paths.some((p) => attachmentKind(p))) {
        setHold(false);
        playOnce('reject', REJECT_MS);
        return;
      }
      // 直接接「吞下、回彈成笑眼」那一段（還沒吸到張嘴那一刻就放開的，跳到那一刻；原本要等整段 3.4 秒，使用者覺得慢），
      // 播完再請 Main 展開小面板、放進附件球。跳的時間用瀏覽器原生的 Web Animations（吸氣的動畫都是 INHALE_MS 長）
      for (const a of document.querySelector('.bot')?.getAnimations({ subtree: true }) ?? [])
        if (a.effect?.getTiming().duration === INHALE_MS && Number(a.currentTime ?? 0) % INHALE_MS < INHALE_HOLD_MS)
          a.currentTime = INHALE_HOLD_MS;
      dropping.current = true;
      setHold(false);
      onceTimer.current = setTimeout(() => {
        dropping.current = false;
        setOnce(null);
        void api.ball.dropFiles(paths);
      }, INHALE_MS - INHALE_HOLD_MS);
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
  }, [once, llmReady]);

  // 球的狀態：提醒到點 > 播一輪的 > 助理無法啟動 > 送出（紙飛機射出）> 回答的狀態 > 小面板有字還沒送出（紙飛機繞圈）> 待機
  const state: BallState = v.alert
    ? 'alert'
    : (once ?? (agentDown ? 'error' : shoot ? 'shoot' : mood !== 'idle' ? mood : v.typing ? 'typing' : 'idle'));
  /** 畫面上的角色；換角色的動畫播放中是 null（兩個都畫在動畫裡） */
  const cur: BallSkin | null = swap ? null : (shown ?? 'ball');
  // fb：造型包的 CSS 用 .fb.<造型的 class>.<外層狀態> 選（skins/README.md），不能拿掉
  const wrap = [
    'fb',
    cur ? skinClass(cur) : '',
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
        setTimeout(() => setPress(false), MS.press);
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
        {swap ? swapView(swap) : botOf(cur ?? 'ball', state)}
      </div>
    </div>
  );
}

/** 換角色的動畫；兩個都是待機的樣子，各自外面包一層自己的 class（白球那一顆不能被造型的樣式套到） */
function swapView(swap: Swap) {
  const side = (cls: string, sk: BallSkin) => <div className={cls + ' ' + skinClass(sk)}>{botOf(sk, 'idle')}</div>;
  /** 造型提供的特效：包一層那個造型的 class（造型的樣式只能寫在自己的 class 底下） */
  const fx = (sk: BallSkin | null, key?: string) => {
    const m = sk && skinModule(sk);
    return m ? <div key={key} className={'swapfx ' + m.cls} dangerouslySetInnerHTML={{ __html: m.swapFx }} /> : null;
  };
  if (swap.kind === 'swallow')
    return (
      // 吸進去（a），再倒著播吐出新的（b）：動作跟吞檔案一樣（ball.css 的 sw-swallow）
      <div className={'swapbox ' + swap.phase}>
        {/* key：吐的時候換一個新的元素——同一組動畫播完後只改方向（reverse）不會重新播，眼睛會一直閉著（2026-12-02 使用者試用） */}
        {fx(swap.via, swap.phase)}
        {side('from', swap.from)}
        {side('to', swap.to)}
      </div>
    );
  // torii：鳥居（造型的特效）在兩個角色後面，光（burst）蓋在前面
  if (swap.kind === 'torii')
    return (
      <div className="hswap torii">
        {fx(swap.via)}
        {side('from', swap.from)}
        {side('to', swap.to)}
        <div className="burst" />
      </div>
    );
  // in 降下來套上、out 往上飛走（用那個造型的特效）；morph 只閃一下
  return (
    <div className={'hswap ' + swap.kind}>
      {side('from', swap.from)}
      {side('to', swap.to)}
      {fx(swap.via)}
      <div className="burst" />
    </div>
  );
}

/** 畫一顆球：白球照 anim.css；造型多了身體、光環、髮飾、螢幕畫面等，特效換成造型的（造型包，ballSkin.ts） */
function botOf(sk: BallSkin, state: BallState) {
  const st = STATES[state];
  const m = skinModule(sk);
  const fx = m ? m.fx[state] : st.fx;
  const face = m ? m.face + (m.stateFace?.[state] ?? '') : st.face;
  return (
    // key：換狀態、換角色時重新開始動畫
    <div key={sk + state} className={'bot ' + st.cls}>
      <div className="shadow" />
      <div className="unit">
        <div className="body">
          {m && <div dangerouslySetInnerHTML={{ __html: m.bodyBack }} />}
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
            {face && <span dangerouslySetInnerHTML={{ __html: face }} />}
          </div>
          {/* 身體最上層：每個狀態都有的配件，接著是只有這個狀態才有的（body-<狀態>.html，例如螢幕畫面） */}
          {m && <div dangerouslySetInnerHTML={{ __html: m.accessories + (m.stateBody[state] ?? '') }} />}
        </div>
        {m?.outside && <div dangerouslySetInnerHTML={{ __html: m.outside }} />}
        <div className="fx" dangerouslySetInnerHTML={{ __html: fx }} />
      </div>
    </div>
  );
}
