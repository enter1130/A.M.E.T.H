// 懸浮球和小面板的狀態機（09 §20）：09 §20 #1～#8 的情境、原本的行為不能退步、亂序事件下的不變條件
import { describe, expect, it } from 'vitest';
import { panelLayout, peekTarget, type Display, type Point } from './ball-geometry.js';
import {
  init,
  interactiveAt,
  panelVisible,
  step,
  suppressed,
  view,
  type BallEvent,
  type BallModel,
  type Effect,
} from './ball-state.js';

const d = (id: number, x: number, y: number, w = 1536, h = 960): Display => ({
  id,
  bounds: { x, y, width: w, height: h },
  workArea: { x, y, width: w, height: h - 48 },
});
const main = d(1, 0, 0);
const top = d(2, 0, -864, 1536, 864);

/**
 * 模擬 ball.ts：照 effects 做，之後才會發生的事（滾完、滑完、計時、小面板回報）排在 pending，由測試決定送不送、什麼順序送
 */
class World {
  m: BallModel;
  fx: Effect[] = [];
  /** 之後才會發生的事 */
  pending: BallEvent[] = [];
  /** 球的視窗 / 小面板視窗看得到嗎、球的視窗在哪（球心） */
  ballShown = false;
  panelShown = false;
  winAt: Point;
  /** 小面板頁面收到的最後一個展開 / 收起 */
  panelMsgs: { seq: number; open: boolean; instant: boolean }[] = [];
  files: string[][] = [];
  saved: (Point | null)[] = [];
  alertClicks = 0;
  following = false;

  constructor(o: Partial<Parameters<typeof init>[0]> = {}) {
    const r = init({ displays: [main], primary: main, trayHidden: false, mainOpen: false, ...o });
    this.m = r.m;
    this.winAt = r.m.at;
    this.apply(r.fx);
  }

  send(ev: BallEvent): this {
    const r = step(this.m, ev);
    this.m = r.m;
    this.apply(r.fx);
    return this;
  }

  private apply(fx: Effect[]) {
    this.fx.push(...fx);
    for (const e of fx) {
      switch (e.t) {
        case 'stop':
          this.following = false;
          // 正在跑的滑動 / 滾動不會再送完成（真的 ball.ts 也是停掉計時器）
          this.pending = this.pending.filter((p) => p.t !== 'slideDone' && p.t !== 'rollDone' && p.t !== 'at');
          break;
        case 'place':
          this.winAt = e.at;
          break;
        case 'slide':
          this.pending.push({ t: 'slideDone', seq: e.seq });
          break;
        case 'roll':
          if (e.visible) this.ballShown = true;
          this.pending.push({ t: 'rollDone', seq: e.seq });
          break;
        case 'hideBall':
          this.ballShown = false;
          break;
        case 'follow':
          this.following = true;
          break;
        case 'panelShow':
          this.panelShown = true;
          break;
        case 'panelHide':
          this.panelShown = false;
          break;
        case 'panelSend':
          this.panelMsgs.push(e.msg);
          // 小面板頁面：展開就回報「好了」；收起（不是立刻）播完回報
          if (e.msg.open) this.pending.push({ t: 'panelReady', seq: e.msg.seq });
          else if (!e.msg.instant) this.pending.push({ t: 'panelClosed', seq: e.msg.seq });
          break;
        case 'panelFiles':
          this.files.push(e.paths);
          break;
        case 'saveHome':
          this.saved.push(e.home);
          break;
        case 'alertClicked':
          this.alertClicks++;
          break;
        case 'after':
          this.pending.push(e.ev);
          break;
      }
    }
  }

  /** 送出所有排著的（照順序，送的過程新排的也送），最多 n 個 */
  flush(n = 100): this {
    while (this.pending.length && n-- > 0) this.send(this.pending.shift()!);
    return this;
  }

  /** 只送某一種排著的 */
  deliver(t: BallEvent['t']): this {
    const i = this.pending.findIndex((p) => p.t === t);
    if (i >= 0) this.send(this.pending.splice(i, 1)[0]!);
    return this;
  }

  /** App 啟動：兩個頁面載入好、球滾出來 */
  static started(o: Partial<Parameters<typeof init>[0]> = {}): World {
    return new World(o).send({ t: 'ballLoaded' }).send({ t: 'panelLoaded' }).flush();
  }
}

describe('啟動和出現', () => {
  it('啟動：建兩個視窗；頁面載入好才滾出來，滾完才算顯示', () => {
    const w = new World();
    expect(w.fx.map((e) => e.t)).toEqual(['ensureBall', 'ensurePanel']);
    expect(w.m.vis).toBe('hidden');
    w.send({ t: 'ballLoaded' });
    expect(w.m.vis).toBe('appearing');
    expect(w.ballShown).toBe(true);
    w.flush();
    expect(w.m.vis).toBe('shown');
  });

  it('系統匣隱藏中啟動：不出現；取消隱藏才滾出來，而且記住', () => {
    const w = new World({ trayHidden: true }).send({ t: 'ballLoaded' }).flush();
    expect(w.m.vis).toBe('hidden');
    w.send({ t: 'trayHidden', on: false }).flush();
    expect(w.m.vis).toBe('shown');
    expect(w.fx).toContainEqual({ t: 'saveHidden', on: false });
  });

  it('滾出去還沒滾完又叫出來（截圖、全螢幕很快結束，11/30）：舊的「滾完藏起來」不算數，球留著', () => {
    const w = World.started();
    w.send({ t: 'fsHidden', on: true });
    expect(w.m.vis).toBe('vanishing');
    const stale = w.pending.find((p) => p.t === 'rollDone')!;
    w.send({ t: 'fsHidden', on: false });
    w.send(stale);
    expect(w.m.vis).toBe('appearing');
    expect(w.ballShown).toBe(true);
    w.flush();
    expect(w.m.vis).toBe('shown');
    expect(w.ballShown).toBe(true);
  });

  it('全螢幕中取消系統匣隱藏：還是藏著，離開全螢幕才出現', () => {
    const w = World.started();
    w.send({ t: 'trayHidden', on: true }).flush();
    w.send({ t: 'fsHidden', on: true }).send({ t: 'trayHidden', on: false }).flush();
    expect(w.m.vis).toBe('hidden');
    w.send({ t: 'fsHidden', on: false }).flush();
    expect(w.m.vis).toBe('shown');
  });
});

describe('09 §20 的問題', () => {
  it('#1 小面板頁面還沒載入好就點球：載入好才送展開，回報了才算開著', () => {
    const w = new World().send({ t: 'ballLoaded' }).flush();
    w.send({ t: 'click' });
    expect(w.m.panel).toBe('opening');
    expect(w.panelMsgs).toEqual([]);
    w.send({ t: 'panelLoaded' });
    expect(w.panelMsgs.at(-1)).toMatchObject({ open: true, seq: w.m.panelSeq });
    w.flush();
    expect(w.m.panel).toBe('open');
  });

  it('#1 展開沒回報（訊息掉了）：不算開著，點球是收起不是再開一次', () => {
    const w = World.started().send({ t: 'click' });
    w.pending = [{ t: 'clickGuardEnd' }]; // 回報掉了；點兩下的間隔過了
    expect(w.m.panel).toBe('opening');
    w.flush().send({ t: 'click' });
    expect(w.m.panel).toBe('closing');
  });

  it('點兩下球：第二下不算，小面板照樣展開；間隔過了再點才收起（UI-38 ①）', () => {
    const w = World.started().send({ t: 'click' }).send({ t: 'click' });
    expect(w.m.panel).toBe('opening');
    w.flush();
    expect(w.m.panel).toBe('open');
    w.send({ t: 'click' });
    expect(w.m.panel).toBe('closing');
  });

  it('#2 小面板視窗關掉或當掉：狀態重設、重建，之後點球打得開', () => {
    const w = World.started().send({ t: 'click' }).flush();
    expect(w.m.panel).toBe('open');
    w.send({ t: 'panelGone' });
    expect(w.m.panel).toBe('closed');
    expect(w.fx.at(-2)).toEqual({ t: 'ensurePanel' });
    w.send({ t: 'panelLoaded' }).send({ t: 'click' }).flush();
    expect(w.m.panel).toBe('open');
    expect(w.panelShown).toBe(true);
  });

  it('#3 球的頁面重新載入：一載入就整份送目前的狀態；按住沒放開的不算', () => {
    const w = World.started({ mainOpen: true });
    w.send({ t: 'ballDown' });
    const n = w.fx.length;
    w.send({ t: 'ballLoaded' });
    expect(w.fx.slice(n)).toContainEqual({ t: 'view' });
    expect(view(w.m).peek).toBe(w.m.peek);
    expect(w.m.pressed).toBe(false);
    expect(interactiveAt(w.m, { x: 0, y: 0 })).toBe(false);
  });

  it('#4 小面板開著時拖球：先收起，偷看不會跟拖動搶著搬球', () => {
    const w = World.started({ mainOpen: true });
    w.send({ t: 'click' }).flush();
    expect(w.m.peek).toBe(null);
    const at = w.m.at;
    w.send({ t: 'dragStart', cursor: at });
    expect(w.m.panel).toBe('closed');
    expect(w.m.motion.kind).toBe('drag');
    expect(w.m.peek).toBe(null);
    w.send({ t: 'dragMove', cursor: { x: at.x - 200, y: at.y - 100 } });
    expect(w.m.at).toEqual({ x: at.x - 200, y: at.y - 100 });
    w.flush();
    expect(w.m.motion.kind).toBe('drag');
  });

  it('#5 滑回原位途中點開小面板：照樣滑回原位，不會停在半路', () => {
    const w = World.started({ mainOpen: true });
    expect(w.m.peek).not.toBe(null);
    w.send({ t: 'mainOpen', on: false });
    expect(w.m.motion.kind).toBe('slide');
    w.send({ t: 'click' }).flush();
    expect(w.m.at).toEqual(w.m.home);
    expect(w.m.panel).toBe('open');
  });

  it('#5 滑到一半按住球、沒拖就放開：滑到該在的位置，不停在半路（亂序測試找到的）', () => {
    const w = World.started();
    w.send({ t: 'mainOpen', on: true });
    const s = w.m.motion as { seq: number };
    w.send({ t: 'at', at: { x: 1480, y: 858 }, seq: s.seq });
    w.send({ t: 'dragStart', cursor: { x: 1480, y: 858 } })
      .send({ t: 'dragEnd' })
      .flush();
    expect(w.m.peek).not.toBe(null);
    expect(w.m.at).toEqual(peekTarget(w.m.home, [main]).center);
  });

  it('#5 偷看中點開小面板：滑回原位，面板放在原位旁邊', () => {
    const w = World.started({ mainOpen: true });
    const home = w.m.home;
    w.send({ t: 'click' });
    expect(w.fx).toContainEqual({ t: 'panelShow', win: panelLayout(home, [main]).win });
    w.flush();
    expect(w.m.at).toEqual(home);
    expect(w.m.peek).toBe(null);
  });

  it('#8 螢幕設定變了：拖動停下、球回到該在的位置；小面板開著就搬過去，不收起', () => {
    const w = World.started({ displays: [main, top] });
    w.send({ t: 'click' }).flush();
    w.send({ t: 'displays', displays: [main, top], primary: main });
    expect(w.m.panel).toBe('open');
    expect(w.fx.at(-1)).toMatchObject({ t: 'panelShow' });
    w.send({ t: 'closePanel', instant: true });
    w.send({ t: 'dragStart', cursor: w.m.at }).send({ t: 'dragMove', cursor: { x: 300, y: -400 } });
    w.send({ t: 'displays', displays: [main], primary: main });
    expect(w.m.motion.kind).toBe('none');
    expect(w.following).toBe(false);
    expect(w.m.home.y).toBeGreaterThan(0);
    expect(w.winAt).toEqual(w.m.home);
  });

  it('#8 球所在的螢幕拔掉：回到主螢幕右下角、忘掉記住的位置', () => {
    const w = World.started({ displays: [main, top], saved: { x: 500, y: -400 } });
    expect(w.m.home).toEqual({ x: 500, y: -400 });
    w.send({ t: 'displays', displays: [main], primary: main });
    expect(w.m.home).toEqual({ x: 1536 - 24 - 30, y: 912 - 24 - 30 });
    expect(w.saved.at(-1)).toBe(null);
  });
});

describe('原本的行為', () => {
  it('點球開 / 關小面板；收起動畫中再點：取消收起，回報過期的收起不會把它藏起來', () => {
    const w = World.started().send({ t: 'click' }).flush();
    expect(w.m.panel).toBe('open');
    w.send({ t: 'click' });
    expect(w.m.panel).toBe('closing');
    const staleClose = w.pending.filter((p) => p.t === 'panelClosed');
    w.send({ t: 'click' });
    for (const p of staleClose) w.send(p);
    w.flush();
    expect(w.m.panel).toBe('open');
    expect(w.panelShown).toBe(true);
  });

  it('小面板請 Main 收起（Esc、點到別處）：播完才藏視窗；沒回報也會藏', () => {
    const w = World.started().send({ t: 'click' }).flush();
    w.send({ t: 'panelCloseReq' });
    expect(w.panelShown).toBe(true);
    // 小面板頁面沒回報：只剩計時
    w.pending = w.pending.filter((p, i, a) => a.findIndex((q) => q.t === p.t) !== i || p.t === 'panelClosed');
    w.flush();
    expect(w.m.panel).toBe('closed');
    expect(w.panelShown).toBe(false);
  });

  it('藏起來時小面板立刻收起；全螢幕時小面板開著就不藏', () => {
    const w = World.started().send({ t: 'click' }).flush();
    w.send({ t: 'fsHidden', on: true });
    expect(w.m.vis).toBe('shown');
    expect(w.m.panel).toBe('open');
    w.send({ t: 'trayHidden', on: true });
    expect(w.m.panel).toBe('closed');
    expect(w.panelShown).toBe(false);
    expect(w.panelMsgs.at(-1)).toMatchObject({ open: false, instant: true });
    w.flush();
    expect(w.m.vis).toBe('hidden');
    expect(w.ballShown).toBe(false);
  });

  it('提醒：藏著時不跳、回來補跳；點正在跳的球 → 停、切到那個對話、展開小面板；1 分鐘自己停（舊的計時不算）', () => {
    const w = World.started({ trayHidden: true });
    w.send({ t: 'alert', panel: true });
    expect(w.m.alert).toBe(false);
    w.send({ t: 'trayHidden', on: false }).deliver('rollDone');
    expect(w.m.alert).toBe(true);
    expect(w.m.vis).toBe('shown');
    w.send({ t: 'alert', panel: true });
    const first = w.pending.find((p) => p.t === 'alertTimeout')!;
    w.pending = w.pending.filter((p) => p !== first);
    w.send({ t: 'alert', panel: true });
    w.send(first);
    expect(w.m.alert).toBe(true);
    w.send({ t: 'click' }).flush();
    expect(w.m.alert).toBe(false);
    expect(w.alertClicks).toBe(1);
    expect(w.m.panel).toBe('open');
    const v = World.started();
    v.send({ t: 'alert', panel: true }).deliver('alertTimeout');
    expect(v.m.alert).toBe(false);
    // 好幾個提醒、或對話不在了：點球不展開小面板（Main 打開主視窗的任務頁）
    const u = World.started();
    u.send({ t: 'alert', panel: false }).send({ t: 'click' }).flush();
    expect(u.alertClicks).toBe(1);
    expect(u.m.panel).toBe('closed');
  });

  it('拖動：球整顆留在工作區；放開超過 3px 記住位置，主視窗開著就等落地播完再躲到邊', () => {
    const w = World.started({ mainOpen: true });
    const at0 = w.m.at;
    w.send({ t: 'dragStart', cursor: at0 }).send({ t: 'dragStart', cursor: at0 });
    expect(w.fx.filter((e) => e.t === 'follow')).toHaveLength(1);
    w.send({ t: 'dragMove', cursor: { x: 5000, y: 300 } });
    expect(w.m.at.x).toBe(1536 - 30 + (at0.x - at0.x));
    w.send({ t: 'dragMove', cursor: { x: 700, y: 400 } }).send({ t: 'dragEnd' });
    expect(w.m.home).toEqual({ x: 700, y: 400 });
    expect(w.saved.at(-1)).toEqual({ x: 700, y: 400 });
    expect(w.m.peek).toBe(null);
    w.deliver('settled');
    expect(w.m.peek).not.toBe(null);
    w.flush();
    expect(w.m.at).toEqual(peekTarget({ x: 700, y: 400 }, [main]).center);
  });

  it('沒拖動（≤ 3px）：不記住位置', () => {
    const w = World.started();
    const at = w.m.at;
    w.send({ t: 'dragStart', cursor: at })
      .send({ t: 'dragMove', cursor: { x: at.x + 2, y: at.y } })
      .send({ t: 'dragEnd' });
    expect(w.saved).toEqual([]);
  });

  it('拖檔案到球上：展開小面板，回報好了才送檔案；已經開著就直接送；藏著時不留', () => {
    const w = World.started();
    w.send({ t: 'dropFiles', paths: ['a.png'] });
    expect(w.files).toEqual([]);
    w.flush();
    expect(w.files).toEqual([['a.png']]);
    w.send({ t: 'dropFiles', paths: ['b.pdf'] });
    expect(w.files).toEqual([['a.png'], ['b.pdf']]);
    const h = World.started().send({ t: 'trayHidden', on: true }).flush();
    h.send({ t: 'dropFiles', paths: ['c.txt'] });
    expect(h.m.pendingFiles).toEqual([]);
  });

  it('右鍵選單「新對話」之後開小面板；收起時「打字中」清掉', () => {
    const w = World.started().send({ t: 'openPanel' }).flush();
    expect(w.m.panel).toBe('open');
    w.send({ t: 'panelInput', typing: true });
    expect(view(w.m).typing).toBe(true);
    w.send({ t: 'closePanel', instant: true });
    expect(view(w.m).typing).toBe(false);
  });

  it('點穿：游標在球上才接收；按住、拖動中一直接收；藏著、滾動中不接收', () => {
    const w = World.started();
    const at = w.m.at;
    expect(interactiveAt(w.m, at)).toBe(true);
    expect(interactiveAt(w.m, { x: at.x + 40, y: at.y })).toBe(false);
    w.send({ t: 'ballDown' });
    expect(interactiveAt(w.m, { x: at.x + 200, y: at.y })).toBe(true);
    w.send({ t: 'ballUp' }).send({ t: 'trayHidden', on: true });
    expect(interactiveAt(w.m, at)).toBe(false);
  });

  it('偷看：主視窗打開就滑到邊、關掉就回原位', () => {
    const w = World.started();
    w.send({ t: 'mainOpen', on: true }).flush();
    expect(w.m.at).toEqual(peekTarget(w.m.home, [main]).center);
    w.send({ t: 'mainOpen', on: false }).flush();
    expect(w.m.at).toEqual(w.m.home);
  });

  it('滑動途中開始拖：從現在的位置開始，不會跳', () => {
    const w = World.started();
    w.send({ t: 'mainOpen', on: true });
    const s = w.m.motion as { seq: number };
    w.send({ t: 'at', at: { x: 1400, y: 858 }, seq: s.seq });
    w.send({ t: 'dragStart', cursor: { x: 1400, y: 858 } }).send({ t: 'dragMove', cursor: { x: 1390, y: 858 } });
    expect(w.m.at).toEqual({ x: 1390, y: 858 });
  });

  it('畫面狀態沒變就不送（拖動時不會每一格都送）', () => {
    const w = World.started();
    w.send({ t: 'dragStart', cursor: w.m.at });
    const n = w.fx.length;
    w.send({ t: 'dragMove', cursor: { x: 800, y: 500 } });
    expect(w.fx.slice(n).map((e) => e.t)).toEqual(['place']);
  });
});

describe('亂序事件', () => {
  // 隨機送使用者 / 系統事件，排著的完成事件也隨機挑（含過期的）；每一步檢查不變條件
  const rnd = (seed: number) => () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  const ACTIONS: ((w: World, r: () => number) => BallEvent)[] = [
    () => ({ t: 'click' }),
    () => ({ t: 'openPanel' }),
    () => ({ t: 'panelCloseReq' }),
    (_w, r) => ({ t: 'closePanel', instant: r() < 0.5 }),
    (_w, r) => ({ t: 'trayHidden', on: r() < 0.3 }),
    (_w, r) => ({ t: 'fsHidden', on: r() < 0.4 }),
    (_w, r) => ({ t: 'mainOpen', on: r() < 0.5 }),
    (w) => ({ t: 'dragStart', cursor: w.m.at }),
    (_w, r) => ({ t: 'dragMove', cursor: { x: r() * 1600, y: r() * 1000 } }),
    () => ({ t: 'dragEnd' }),
    () => ({ t: 'ballDown' }),
    () => ({ t: 'ballUp' }),
    () => ({ t: 'alert', panel: true }),
    () => ({ t: 'ballLoaded' }),
    () => ({ t: 'ballGone' }),
    () => ({ t: 'panelLoaded' }),
    () => ({ t: 'panelGone' }),
    (_w, r) => ({ t: 'dropFiles', paths: r() < 0.5 ? ['x.png'] : [] }),
    (_w, r) => ({ t: 'panelInput', typing: r() < 0.5 }),
    (_w, r) =>
      r() < 0.5
        ? { t: 'displays', displays: [main, top], primary: main }
        : { t: 'displays', displays: [main], primary: main },
  ];

  const check = (w: World, where: string) => {
    const m = w.m;
    const msg = `${where} ${JSON.stringify({ vis: m.vis, motion: m.motion, panel: m.panel, peek: m.peek })}`;
    // 藏著：小面板一定收著、不跳、不在偷看，球在滾出去或已經藏起
    if (suppressed(m)) {
      expect(m.panel, msg).toBe('closed');
      expect(m.alert, msg).toBe(false);
      expect(['vanishing', 'hidden'], msg).toContain(m.vis);
    }
    // 小面板開著（回報過）一定是回報了這一次
    if (m.panel === 'open') expect(m.panelPage, msg).toBe(true);
    // 拖動只在顯示時；拖動和小面板不會同時
    if (m.motion.kind === 'drag') {
      expect(m.vis, msg).toBe('shown');
      expect(panelVisible(m), msg).toBe(false);
    }
    // 滾動只在出現 / 隱藏中；出現 / 隱藏中一定在滾
    expect(m.motion.kind === 'roll', msg).toBe(m.vis === 'appearing' || m.vis === 'vanishing');
    // 跟著游標只在拖動時
    expect(w.following, msg).toBe(m.motion.kind === 'drag');
    // 停著、顯示中：球在 home，偷看中就在邊緣
    if (m.vis === 'shown' && m.motion.kind === 'none') {
      expect(m.at, msg).toEqual(m.peek ? peekTarget(m.home, m.displays).center : m.home);
    }
    // 不是顯示中不接收滑鼠
    if (m.vis !== 'shown') expect(interactiveAt(m, m.at), msg).toBe(false);
    // 小面板視窗看得到 ⇔ 開著或收起動畫中
    expect(w.panelShown, msg).toBe(m.panel !== 'closed');
    // 球的視窗看得到 ⇔ 不是藏著（頁面不在的話視窗也不在）
    if (m.ballPage) expect(w.ballShown, msg).toBe(m.vis !== 'hidden');
  };

  for (let seed = 1; seed <= 40; seed++) {
    it(`種子 ${seed}：2,000 步都符合不變條件`, () => {
      const r = rnd(seed);
      const w = new World({ displays: [main, top] });
      // 球的視窗關掉（ballGone）時，真的 ball.ts 視窗也不在了
      for (let i = 0; i < 2000; i++) {
        let ev: BallEvent;
        if (w.pending.length && r() < 0.45) {
          // 排著的隨機挑一個（亂序）
          ev = w.pending.splice(Math.floor(r() * w.pending.length), 1)[0]!;
        } else {
          ev = ACTIONS[Math.floor(r() * ACTIONS.length)]!(w, r);
          if (ev.t === 'ballGone') w.ballShown = false;
        }
        // 滑動中 Main 每一格回報位置
        if (w.m.motion.kind === 'slide' && r() < 0.2) {
          const s = w.m.motion;
          w.send({ t: 'at', at: { x: (w.m.at.x + s.to.x) / 2, y: (w.m.at.y + s.to.y) / 2 }, seq: s.seq });
        }
        w.send(ev);
        check(w, `種子 ${seed} 第 ${i} 步 ${ev.t}`);
      }
    });
  }
});
