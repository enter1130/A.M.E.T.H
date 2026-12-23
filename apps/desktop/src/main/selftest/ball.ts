// 自動測試：懸浮球（09 §20）
import fs from 'node:fs';
import path from 'node:path';
import { BrowserWindow } from 'electron';
import type { ChatEvent } from '@projecta/shared';
import {
  paintedPixels,
  windowAbove,
  inputChildVisible,
  otherAppInFront,
  dropTopmost,
  type Ctx,
  until,
  wait,
  API,
  type Check,
  type Tools,
} from './common.js';

/** 第 6a 階段：懸浮球本身（09 §10、提案-懸浮球 §1、§4、§5） */
export async function phaseBall(ctx: Ctx, t: Tools, check: Check) {
  const bw = ctx.ball.win!;
  const bjs = <T>(code: string) => bw.webContents.executeJavaScript(code, true) as Promise<T>;
  const t0 = Date.now();
  while (bw.webContents.isLoading() && Date.now() - t0 < 10_000) await wait(100);
  await wait(500);
  // 前面的提醒測試讓球在跳：先停下來；最後把目前的對話設回來（重開後的檢查要用）
  ctx.ball.stopAlert();
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  const stateOf = () => bjs<string>(`document.querySelector('[data-state]')?.dataset.state ?? ''`);
  const classOf = () => bjs<string>(`document.querySelector('[data-state]')?.className ?? ''`);

  // 前一段最後的回答播的「完成」等它播完
  for (let i = 0; i < 40 && (await stateOf()) !== 'idle'; i++) await wait(100);
  // 6a-1. 球的視窗：置頂；主視窗不能呼叫 ball.*（「不在工作列」Electron 沒有讀取的方法，只在建立時設定，這裡不檢查）
  const fromMain = await t.callErr('ball.getView()');
  const fromBall = await bjs<string>(`${API}.ball.getView().then(() => '', (e) => e.message)`);
  check(
    '6a-1. 懸浮球視窗：置頂；主視窗不能呼叫 ball.*，球的視窗可以；出現的動畫播完就拿掉',
    bw.isAlwaysOnTop() &&
      /不允許/.test(fromMain) &&
      fromBall === '' &&
      (await stateOf()) === 'idle' &&
      // 出現的動畫播完要拿掉，不然換狀態時又滾一次（使用者錄到的左右橫移）
      !(await classOf()).includes('appear'),
    { 主視窗: fromMain, 球: fromBall || '可以', 狀態: await stateOf() },
  );

  // 6a-2. 跟著回答：工作中 → 完成 → 約 2.4 秒後待機
  await t.call('threads.setCurrent(null)');
  const r = await t.send('慢慢回答，球的狀態');
  await wait(300);
  const during = await stateOf();
  await t.untilFinish(r.runId);
  await wait(150);
  const after = await stateOf();
  await wait(2_600);
  const later = await stateOf();
  await t.call(`threads.delete(${JSON.stringify(r.threadId)})`).catch(() => {});
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
  check(
    '6a-2. 球跟著回答：工作中 → 完成 → 約 2.4 秒後待機',
    during === 'work' && after === 'done' && later === 'idle',
    {
      回答中: during,
      結束: after,
      之後: later,
    },
  );

  // 6a-3. 主視窗打開 → 偷看（滑到最近的邊緣）；關掉 → 回原位
  const home = ctx.ball.state().at;
  ctx.ball.setMainOpen(true);
  await wait(700);
  const pk = ctx.ball.state();
  const pkCls = await classOf();
  ctx.ball.setMainOpen(false);
  await wait(700);
  const back = ctx.ball.state();
  check(
    '6a-3. 主視窗打開：球滑到最近的螢幕邊緣偷看；關掉：回原位',
    !!pk.peeking &&
      Math.abs(pk.at.x - home.x) > 20 &&
      pkCls.includes('peek-') &&
      back.peeking === null &&
      Math.round(back.at.x) === Math.round(home.x) &&
      Math.round(back.at.y) === Math.round(home.y),
    { 原位: home, 偷看: pk.at, 邊: pk.peeking, 回來: back.at },
  );

  // 6a-4. 提醒到點：一直跳；點球停下
  ctx.ball.alert({ page: 'chat' });
  await wait(200);
  const jumping = await stateOf();
  await bjs(`${API}.ball.click()`);
  await wait(200);
  const stopped = await stateOf();
  // 點了也展開小面板（另一個視窗，09 §18）；小面板的視窗才能呼叫 panel.*，球的不行
  const pw = ctx.ball.panelWin!;
  const panelShown = ctx.ball.state().panel && pw.isVisible();
  // 視窗安全（08 §1，window-security.ts）：三個視窗都不跳到別的網址、不開新視窗（被擋下，不會真的連出去）
  const winsBefore = BrowserWindow.getAllWindows().length;
  const locked: Record<string, { 開新視窗: boolean; 網址沒變: boolean }> = {};
  for (const [name, w] of [
    ['主視窗', ctx.win],
    ['懸浮球', bw],
    ['小面板', pw],
  ] as const) {
    const url = w.webContents.getURL();
    const opened = await w.webContents.executeJavaScript(`window.open('https://example.com/') !== null`, true);
    await w.webContents.executeJavaScript(`location.href = 'https://example.com/'; 1`, true);
    await wait(300);
    locked[name] = { 開新視窗: opened as boolean, 網址沒變: w.webContents.getURL() === url };
  }
  check(
    '6a-8. 視窗安全：主視窗、懸浮球、小面板都不能跳到別的網址、不能開新視窗',
    Object.values(locked).every((x) => !x.開新視窗 && x.網址沒變) &&
      BrowserWindow.getAllWindows().length === winsBefore,
    locked,
  );
  const panelFromBall = await bjs<string>(`${API}.panel.requestClose().then(() => '', (e) => e.message)`);
  ctx.ball.closePanel(true);
  await wait(200);
  check(
    '6a-4. 提醒到點：球一直跳；點球就停、展開小面板（另一個視窗）；球的視窗不能呼叫 panel.*',
    jumping === 'alert' &&
      stopped === 'idle' &&
      panelShown &&
      /不允許/.test(panelFromBall) &&
      !ctx.ball.state().panel &&
      !pw.isVisible(),
    { 到點: jumping, 點了: stopped, 面板展開: panelShown, 球呼叫panel: panelFromBall, 收起後: ctx.ball.state().panel },
  );

  // 6c-1. 其他 App 全螢幕時自動隱藏：偵測有在跑（讀得到最前面的視窗）、藏起來 → 滾回來的流程正常。
  // 不用「開一個全螢幕視窗」測：使用者正在用電腦時，Windows 不讓背景的程式搶到最前面，測試視窗不會是前景（2026-11-27 試過）；真的全螢幕交給使用者試
  if (process.platform === 'win32') {
    /** 等到成立要幾毫秒；沒等到是 null */
    const msUntil = async (ok: () => boolean, ms: number) => {
      const t0 = Date.now();
      return (await until(ok, ms)) ? Date.now() - t0 : null;
    };
    await wait(700);
    const seen = ctx.fsLast() as { cls?: string } | null;
    ctx.fsPause(true);
    ctx.ball.setFsHidden(true);
    const hidMs = await msUntil(() => !ctx.ball.state().visible, 4_000);
    ctx.ball.setFsHidden(false);
    const backMs = await msUntil(() => ctx.ball.state().visible, 5_000);
    ctx.fsPause(false);
    check(
      '6c-1. 全螢幕偵測有在跑；全螢幕時球播完隱藏動畫藏起來，離開時滾回來',
      ctx.fsDetectOk && !!seen?.cls && hidMs !== null && backMs !== null,
      { 偵測載入: ctx.fsDetectOk, 最前面的視窗: seen?.cls, 藏起來毫秒: hidMs, 回來毫秒: backMs },
    );
    await wait(1_500);
  }

  // 6a-7. 藏起再顯示幾次之後：真的畫在螢幕上、收得到滑鼠。
  // 技術驗證 22：backgroundThrottling: false 會讓 Chromium 接滑鼠的子視窗一直藏著（11/27 起點不到）；拿掉之後 hide 再 showInactive 畫面是空的
  // （2026-12-01），所以球藏起來就關掉、出現時重建。點不點得到用 Windows API 看子視窗（假的滑鼠事件不經過 Windows，量不到）；畫面用螢幕擷取量
  if (process.platform === 'win32') {
    const shown = async () => {
      const t0 = Date.now();
      while (Date.now() - t0 < 8_000 && ctx.ball.state().vis !== 'shown') await wait(100);
      return ctx.ball.state().vis === 'shown';
    };
    const painted: number[] = [];
    for (let i = 0; i < 3; i++) {
      ctx.ball.setHidden(true);
      await wait(1_600);
      ctx.ball.setHidden(false);
      await shown();
      await wait(300);
      painted.push(await paintedPixels(ctx.ball.win!, '.body', 500));
    }
    const bwin = ctx.ball.win!;
    const pwin = ctx.ball.panelWin!;
    const child = inputChildVisible(bwin);
    check(
      '6a-7. 球藏起再顯示 3 次：每次都真的畫在螢幕上、接滑鼠的子視窗還在（點得到）；兩個視窗都沒關掉 backgroundThrottling',
      painted.every((n) => n > 500) &&
        child === true &&
        ctx.ball.state().visible &&
        bwin.webContents.getBackgroundThrottling() &&
        pwin.webContents.getBackgroundThrottling(),
      { 洋紅像素: painted, 子視窗顯示: child, 狀態: ctx.ball.state() },
    );
  }

  // 6a-13. 球的視窗重新建立（藏起再出現）時，回答正在等你確認：出現後還是「等待確認」（UI-37 ①，chat.live 補上進行中的回答）。
  // 先在小面板開著時讓卡出現：正在看，不發通知；收起小面板才發一則（UI-37 ②）
  if (process.platform === 'win32') {
    await t.call('threads.setCurrent(null)');
    await ctx.ball.win!.webContents.executeJavaScript(`${API}.ball.click()`, true);
    const t00 = Date.now();
    while (ctx.ball.state().panelPhase !== 'open' && Date.now() - t00 < 8_000) await wait(100);
    const n0 = ctx.notes.length;
    const waitingNotes = () => ctx.notes.slice(n0).filter((n) => n.title.startsWith('等你確認：')).length;
    const later = new Date(Date.now() + 3_600_000);
    const p2 = (n: number) => String(n).padStart(2, '0');
    const time = `${later.getFullYear()}-${p2(later.getMonth() + 1)}-${p2(later.getDate())}T${p2(later.getHours())}:${p2(later.getMinutes())}:00`;
    const call = {
      name: 'createTask',
      args: { name: '球的測試', schedule: 'once', time, action: 'remind', text: '球的測試' },
    };
    const rq = await t.send(`TOOLCALLS ${JSON.stringify([call])}`);
    const t0 = Date.now();
    let card: ChatEvent | undefined;
    while (!card && Date.now() - t0 < 15_000) {
      card = (await t.eventsOf(rq.runId)).find((e) => e.type === 'approvalRequired');
      if (!card) await wait(100);
    }
    await wait(500);
    const whileOpen = waitingNotes();
    ctx.ball.closePanel();
    const t01 = Date.now();
    while (waitingNotes() === 0 && Date.now() - t01 < 5_000) await wait(100);
    await wait(300);
    const afterClose = waitingNotes();
    const nowState = () =>
      ctx.ball.win!.webContents.executeJavaScript(
        `document.querySelector('[data-state]')?.dataset.state ?? ''`,
        true,
      ) as Promise<string>;
    await wait(300);
    const before = await nowState();
    ctx.ball.setHidden(true);
    await wait(1_600);
    ctx.ball.setHidden(false);
    const t1 = Date.now();
    while (Date.now() - t1 < 8_000 && ctx.ball.state().vis !== 'shown') await wait(100);
    const t2 = Date.now();
    let again = '';
    while (Date.now() - t2 < 3_000 && (again = await nowState().catch(() => '')) !== 'confirm') await wait(100);
    if (card?.type === 'approvalRequired')
      await t.call(`chat.respondApproval(${JSON.stringify(card.toolCallId)}, 'deny')`);
    await t.untilFinish(rq.runId);
    await t.call(`threads.delete(${JSON.stringify(rq.threadId)})`).catch(() => {});
    await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
    check(
      '6a-13. 等你確認：小面板開著時不發通知，收起才發一則；球藏起再出現還是「等待確認」（補上進行中的回答）',
      !!card && whileOpen === 0 && afterClose === 1 && before === 'confirm' && again === 'confirm',
      { 確認卡: !!card, 開著時的通知: whileOpen, 收起後的通知: afterClose, 藏之前: before, 出現後: again },
    );
  }

  // 6b：09 §20 的情境（小面板開關、頁面重新載入、拖動、螢幕變更），小面板有沒有真的畫在螢幕上用螢幕擷取量（決定 ⑥）
  if (process.platform === 'win32') {
    const ballJs = (code: string) => ctx.ball.win!.webContents.executeJavaScript(code, true) as Promise<unknown>;
    const clickBall = () => ballJs(`${API}.ball.click()`);
    const phase = () => ctx.ball.state().panelPhase;
    const pw = () => ctx.ball.panelWin!;
    // 測試途中有人用別的程式：小面板失去焦點就照設計收起，看起來像沒畫出來（2026-12-23 查到）。失敗時寫出是誰拿走焦點
    const taken: string[] = [];
    pw().on('blur', () => {
      const other = phase() === 'closed' || phase() === 'closing' ? null : otherAppInFront();
      if (other) taken.push(other);
    });
    // 展開後「最上層」不見（技術驗證 114）：記下是第幾毫秒、那時小面板的階段和最前面的視窗
    const lost: string[] = [];
    let top = false;
    let since = 0;
    const watch = setInterval(() => {
      const win = ctx.ball.panelWin;
      const now = !!win && !win.isDestroyed() && win.isAlwaysOnTop();
      if (now && !top) since = Date.now();
      if (!now && top) lost.push(`${Date.now() - since} 毫秒，${phase()}，最前面是 ${otherAppInFront() ?? '這個 App'}`);
      top = now;
    }, 10);
    const focusTaken = () => {
      const by = taken.splice(0);
      const gone = lost.splice(0);
      return {
        ...(by.length ? { 焦點被別的程式拿走: by } : {}),
        ...(gone.length ? { 最上層不見: gone } : {}),
      };
    };
    /** 展開好了（伸縮動畫約 0.75 秒）再量小面板畫在螢幕上的像素 */
    const openAndMeasure = async () => {
      const ok = await until(() => phase() === 'open');
      await wait(900);
      return ok ? await paintedPixels(pw(), '.pnl', 5_000) : -1;
    };
    const closeIt = async () => {
      if (phase() !== 'closed') await clickBall();
      return (await until(() => phase() === 'closed')) && !pw().isVisible();
    };

    // 6b-1. 開關 5 次：每次展開都真的畫在螢幕上、收起後視窗藏起來（12/01 兩次「開著卻透明」）。
    // 量的是螢幕擷取：沒畫出來的那次留下截圖和視窗狀態（paintedPixels）
    const px: number[] = [];
    let hid = true;
    for (let i = 0; i < 5; i++) {
      await clickBall();
      px.push(await openAndMeasure());
      hid = (await closeIt()) && hid;
    }
    check('6b-1. 小面板開關 5 次：每次展開都真的畫在螢幕上，收起後視窗藏起來', px.every((n) => n > 5_000) && hid, {
      洋紅像素: px,
      收起: hid,
      ...focusTaken(),
    });

    // 6b-2. 小面板的頁面重新載入中點球（#1）：載入好才送展開，回報了才算開著，畫在螢幕上
    pw().webContents.reload();
    await clickBall();
    const during = phase();
    const px2 = await openAndMeasure();
    const closed2 = await closeIt();
    check('6b-2. 小面板頁面重新載入中點球：載入好才展開、畫在螢幕上', during === 'opening' && px2 > 5_000 && closed2, {
      點的時候: during,
      洋紅像素: px2,
      ...focusTaken(),
    });

    // 6b-3. 球的頁面重新載入後點（#3）：狀態從 Main 拿，點得開
    ctx.ball.win!.webContents.reload();
    await until(() => !ctx.ball.win!.webContents.isLoading());
    await wait(500);
    await clickBall();
    const px3 = await openAndMeasure();
    const closed3 = await closeIt();
    check('6b-3. 球的頁面重新載入後點：小面板展開、畫在螢幕上', px3 > 5_000 && closed3, {
      洋紅像素: px3,
      ...focusTaken(),
    });

    // 6b-4. 小面板開著時拖球（#4）：先收起再拖；放開後球停著（放開那一刻的位置＝0.5 秒後的位置）。
    // 拖動中球跟著電腦真正的游標走：測試時有人動滑鼠，球會被拖到別的地方、記成新位置（正確行為），
    // 所以不跟拖之前的原位比（2026-12-03：使用者同時在用電腦，三次失敗都是這樣）
    const home = ctx.ball.state().home;
    await clickBall();
    await until(() => phase() === 'open');
    await ballJs(`${API}.ball.press(true).then(() => ${API}.ball.dragStart())`);
    const phase4 = phase();
    await wait(200);
    await ballJs(`${API}.ball.dragEnd().then(() => ${API}.ball.press(false))`);
    const released = ctx.ball.state().at;
    await wait(500);
    const st4 = ctx.ball.state();
    check(
      '6b-4. 小面板開著時拖球：先收起小面板；放開後球停著，沒有被偷看或滑動搶著搬',
      phase4 === 'closed' && !pw().isVisible() && Math.hypot(st4.at.x - released.x, st4.at.y - released.y) < 2,
      { 拖的時候: phase4, 原位: home, 放開時: released, 放開後: st4.at },
    );

    // 6b-5. 主視窗開著時（偷看中）按住球沒移動就放開：不算拖動（畫面要移動超過 4px 才開始拖），球留在偷看的位置；主視窗關掉後回原位
    ctx.ball.setMainOpen(true);
    await until(() => !!ctx.ball.state().peeking);
    await wait(600);
    const peekAt = ctx.ball.state().at;
    await ballJs(`${API}.ball.press(true)`);
    await wait(300);
    await ballJs(`${API}.ball.press(false)`);
    await wait(600);
    const st5 = ctx.ball.state();
    ctx.ball.setMainOpen(false);
    await wait(700);
    const back5 = ctx.ball.state();
    check(
      '6b-5. 偷看中按住球沒移動就放開：還在偷看的位置；主視窗關掉後回原位',
      !!st5.peeking &&
        Math.hypot(st5.at.x - peekAt.x, st5.at.y - peekAt.y) < 2 &&
        !back5.peeking &&
        Math.hypot(back5.at.x - back5.home.x, back5.at.y - back5.home.y) < 2,
      { 偷看: peekAt, 放開後: st5.at, 回原位: back5.at },
    );

    // 6b-6. 小面板開著時螢幕設定變了（#8）：小面板不收起、搬到該在的位置，照樣畫在螢幕上
    await clickBall();
    await until(() => phase() === 'open');
    ctx.ball.refreshDisplays();
    await wait(300);
    const phase6 = phase();
    const px6 = await openAndMeasure();
    const closed6 = await closeIt();
    check('6b-6. 小面板開著時螢幕設定變了：小面板不收起、照樣畫在螢幕上', phase6 === 'open' && px6 > 5_000 && closed6, {
      之後: phase6,
      洋紅像素: px6,
      ...focusTaken(),
    });
    clearInterval(watch);
  }

  // 6b-7、6b-8：球是小面板的子視窗（2026-12-02：一開始打字，Windows 就把小面板排到球前面）
  if (process.platform === 'win32') {
    const clickBall = () =>
      ctx.ball.win!.webContents.executeJavaScript(`${API}.ball.click()`, true) as Promise<unknown>;
    const phase = () => ctx.ball.state().panelPhase;

    // 6b-7. 小面板展開後被 Windows 排到最前面（打字、拿焦點時會這樣）：球還是在小面板前面
    await clickBall();
    await until(() => phase() === 'open');
    await wait(400);
    const above1 = windowAbove(ctx.ball.win!, ctx.ball.panelWin!);
    ctx.ball.panelWin!.moveTop();
    ctx.ball.panelWin!.focus();
    await wait(400);
    const above2 = windowAbove(ctx.ball.win!, ctx.ball.panelWin!);
    await clickBall();
    await until(() => phase() === 'closed');
    check(
      '6b-7. 球在小面板前面；小面板被排到最前面之後還是（子視窗）；小面板收起時球照樣看得到',
      above1 && above2 && ctx.ball.win!.getParentWindow() === ctx.ball.panelWin && ctx.ball.state().visible,
      { 展開後: above1, 小面板被排到最前面後: above2 },
    );

    // 6b-9. 最上層被拿掉（技術驗證 114）：下次展開就恢復，球也是
    dropTopmost(ctx.ball.panelWin!);
    const dropped = !ctx.ball.panelWin!.isAlwaysOnTop();
    const front9 = otherAppInFront(); // App 不在前景時 Windows 可能擋掉（技術驗證 115）
    await clickBall();
    await until(() => phase() === 'open');
    const top9 = { 小面板: ctx.ball.panelWin!.isAlwaysOnTop(), 球: ctx.ball.win!.isAlwaysOnTop() };
    if (phase() !== 'closed') await clickBall();
    await until(() => phase() === 'closed');
    check('6b-9. 小面板的「最上層」被拿掉後，下次展開就恢復；球也在最上層', dropped && top9.小面板 && top9.球, {
      拿掉了: dropped,
      ...top9,
      展開前最前面的視窗: front9 ?? '這個 App',
    });

    // 6b-8. 小面板的頁面當掉：小面板重建，球（子視窗會一起被關掉）也重建、滾出來、畫在螢幕上，點得開新的小面板
    const oldPanel = ctx.ball.panelWin!;
    oldPanel.webContents.forcefullyCrashRenderer();
    const back = await until(
      () => !!ctx.ball.panelWin && ctx.ball.panelWin !== oldPanel && !!ctx.ball.win && ctx.ball.state().vis === 'shown',
      12_000,
    );
    await until(() => !ctx.ball.panelWin!.webContents.isLoading());
    await wait(500);
    const px8 = back ? await paintedPixels(ctx.ball.win!, '.body', 500) : -1;
    const child8 = back && ctx.ball.win!.getParentWindow() === ctx.ball.panelWin;
    if (back) await clickBall();
    const open8 = back && (await until(() => phase() === 'open'));
    if (open8) {
      await clickBall();
      await until(() => phase() === 'closed');
    }
    check(
      '6b-8. 小面板的頁面當掉：兩個視窗都重建，球畫在螢幕上、還是小面板的子視窗，點得開',
      back && px8 > 500 && child8 && open8,
      {
        重建: back,
        洋紅像素: px8,
        子視窗: child8,
        點得開: open8,
      },
    );
  }

  // 6a-9～6a-12. 懸浮球造型（09 §22）：出現條件的原文只在本機的 docs/private/ball-phrases.json（不進 git），沒有就跳過這幾項
  const phraseFile = path.resolve(import.meta.dirname, '../../../../docs/private/ball-phrases.json');
  const phrases = fs.existsSync(phraseFile)
    ? (JSON.parse(fs.readFileSync(phraseFile, 'utf8')) as Record<string, string>)
    : null;
  // 球的視窗可能在 6b-8 被重建過：用現在的那個
  const bjsNow = <T>(code: string) => ctx.ball.win!.webContents.executeJavaScript(code, true) as Promise<T>;
  const skinClass = () => bjsNow<string>(`document.querySelector('[data-state]')?.className ?? ''`);
  const swapping = (cls: string) => bjsNow<boolean>(`!!document.querySelector('.${cls}')`);
  const skinNow = async () => (await t.call<{ ballSkin?: string }>('profiles.getCurrent()')).ballSkin;
  if (!phrases?.xiaoai || !phrases.halo) {
    for (const n of ['6a-9', '6a-10', '6a-11', '6a-12'])
      check(`${n}. 懸浮球造型（略過：本機沒有 docs/private/ball-phrases.json）`, true);
  } else {
    const say = (text: string) => t.call<boolean>(`app.trySkinPhrase(${JSON.stringify(text)})`);

    // 6a-9. Main 比對出現條件、換過去（吸掉、吐出的動畫，約 6.8 秒）、設定記住、記成解開的、系統匣有造型的圖；
    //       沒解開的造型畫面拿不到；再說一次換回白球（輸入框先篩：ballPhraseCandidate 的單元測試）
    const near = await say(phrases.xiaoai.slice(0, -1));
    const toX = await say(phrases.xiaoai);
    await wait(400);
    const swapPlayed = await swapping('swapbox');
    await wait(7_000);
    const xClass = await skinClass();
    const xSet = {
      ballSkin: await skinNow(),
      unlockedSkins: (await t.call<{ unlockedSkins?: string[] }>('app.getSettings()')).unlockedSkins,
    };
    const seen = await t.call<{ current: string; skins: { id: string }[] }>('app.ballSkins()');
    const toB = await say(phrases.xiaoai);
    await wait(7_400);
    const bClass = await skinClass();
    const bSaved = await skinNow();
    check(
      '6a-9. 懸浮球造型：換過去（播換造型的動畫）、設定記住、記成解開的、沒解開的拿不到、系統匣有造型的圖；再說一次換回白球',
      !near &&
        toX &&
        swapPlayed &&
        / xiaoai\b/.test(xClass) &&
        xSet.ballSkin === 'xiaoai' &&
        (xSet.unlockedSkins ?? []).includes('xiaoai') &&
        seen.current === 'xiaoai' &&
        seen.skins.map((x) => x.id).join() === 'xiaoai' &&
        ctx.traySkinsOk &&
        toB &&
        !/xiaoai/.test(bClass) &&
        bSaved === undefined,
      {
        差一個字: near,
        換過去: toX,
        播動畫: swapPlayed,
        class: xClass,
        存檔: xSet,
        畫面拿得到: seen.skins.map((x) => x.id),
        造型系統匣圖: ctx.traySkinsOk,
        換回: toB,
        白球的class: bClass,
        換回後存的: bSaved ?? '（沒有）',
        畫面目前: seen.current,
      },
    );

    // 6a-10. 另一個造型：換過去（降下來套上的動畫）、設定記住；再說一次回白球（飛走的動畫）
    const toH = await say(phrases.halo);
    await wait(400);
    const hIn = await swapping('hswap');
    await wait(2_600);
    const hClass = await skinClass();
    const hSaved = await skinNow();
    const toB2 = await say(phrases.halo);
    await wait(400);
    const hOut = await swapping('hswap');
    await wait(2_600);
    const b2Class = await skinClass();
    check(
      '6a-10. 另一個造型：換過去（播動畫）、設定記住；再說一次回白球（播動畫）',
      toH &&
        hIn &&
        / halo\b/.test(hClass) &&
        /\btablet\b/.test(hClass) &&
        hSaved === 'halo' &&
        toB2 &&
        hOut &&
        !/halo|tablet/.test(b2Class) &&
        (await skinNow()) === undefined,
      {
        換過去: toH,
        播動畫: hIn,
        class: hClass,
        存檔: hSaved,
        換回: toB2,
        換回的動畫: hOut,
        白球的class: b2Class,
        最後存的: (await skinNow()) ?? '（沒有）',
      },
    );

    // 6a-11. 設定頁「助理設定」的懸浮球造型：縮圖是白球＋解開的（名字是造型包裡的 name，不是說的那句）；
    //        點縮圖換造型（球跟著換）；沒解開的選不到；重新載入
    const seen2 = await t.call<{ skins: { id: string; label: string; name?: string }[] }>('app.ballSkins()');
    const labels = Object.fromEntries(seen2.skins.map((x) => [x.id, x.label]));
    await t.js(`document.querySelector('.side .foot')?.click(); true`);
    await wait(300);
    const navOk = await t.js<boolean>(
      `(() => { const b = [...document.querySelectorAll('.scat .item')].find((x) => x.textContent.includes('助理設定')); b?.click(); return !!b; })()`,
    );
    await wait(400);
    const tiles = await t.js<string[]>(`[...document.querySelectorAll('.skins .sk .nm')].map((x) => x.textContent)`);
    // 用名字那一格找（縮圖裡的造型 SVG 也有文字節點）
    await t.js(
      `[...document.querySelectorAll('.skins .sk')].find((x) => x.querySelector('.nm')?.textContent === ${JSON.stringify(labels.xiaoai ?? '')})?.click(); true`,
    );
    await wait(7_400);
    const picked = await skinNow();
    const pickedClass = await skinClass();
    const locked = await t.call<string>(`app.setBallSkin('halo-alt')`).then(
      () => 'ok',
      (e: unknown) => String(e),
    );
    await t.call<string>(`app.setBallSkin('ball')`);
    await wait(7_400);
    const reload = await t.call<unknown>('app.reloadSkins()').then(
      () => 'ok',
      (e: unknown) => String(e),
    );
    await t.js(`document.querySelector('.scat .foot')?.click(); true`);
    check(
      '6a-11. 設定頁的懸浮球造型：在助理設定頁、縮圖是白球和解開的（名字是造型包裡的）、點縮圖換造型、沒解開的選不到、重新載入',
      navOk &&
        seen2.skins.every((x) => !!x.name && x.label === x.name) &&
        labels.xiaoai !== phrases.xiaoai &&
        tiles.join() === ['白球', ...seen2.skins.map((x) => x.label)].join() &&
        picked === 'xiaoai' &&
        / xiaoai\b/.test(pickedClass) &&
        locked !== 'ok' &&
        reload === 'ok' &&
        (await skinNow()) === undefined,
      {
        助理設定頁: navOk,
        縮圖數: tiles.length,
        點了之後: picked,
        球的class: pickedClass,
        沒解開的: locked,
        重新載入: reload,
      },
    );

    // 6a-12. 每個個人檔案一個造型（2026-12-03）：換到另一個個人檔案，球換成它的（白球）；換回來，球換回原本的（播動畫）；
    //        解開的造型兩個個人檔案都拿得到
    await t.call(`app.setBallSkin('halo')`);
    await wait(3_000);
    const pa = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    const pb = await t.call<string>(
      `profiles.create(${JSON.stringify({ name: '造型測試', type: 'other', color: 'orange' })})`,
    );
    await t.call(`profiles.setCurrent(${JSON.stringify(pb)})`);
    await wait(400);
    const outPlayed = await swapping('hswap');
    await wait(2_600);
    const bView = await t.call<{ current: string; skins: { id: string }[] }>('app.ballSkins()');
    const bCls = await skinClass();
    await t.call(`profiles.setCurrent(${JSON.stringify(pa)})`);
    await wait(400);
    const inPlayed = await swapping('hswap');
    await wait(2_600);
    const aView = await t.call<{ current: string }>('app.ballSkins()');
    const aCls = await skinClass();
    // 收拾：回白球、刪掉測試用的個人檔案
    await t.call(`app.setBallSkin('ball')`);
    await wait(3_000);
    await t.call(`profiles.delete(${JSON.stringify(pb)})`);
    check(
      '6a-12. 每個個人檔案一個造型：換個人檔案球跟著換（播動畫），新的個人檔案是白球；解開的造型共用',
      bView.current === 'ball' &&
        !/halo|tablet/.test(bCls) &&
        bView.skins.some((x) => x.id === 'halo') &&
        outPlayed &&
        aView.current === 'halo' &&
        / halo\b/.test(aCls) &&
        inPlayed &&
        (await skinNow()) === undefined,
      {
        另一個: { 目前: bView.current, class: bCls, 拿得到: bView.skins.map((x) => x.id), 動畫: outPlayed },
        換回來: { 目前: aView.current, class: aCls, 動畫: inPlayed },
      },
    );

    // 38-13. 畫面說某個包的 style.css 不能用（UI-38 ⑬）：Main 當成讀不進來——目前用的變白球、設定頁「讀不進來」寫原因、
    //        球是白球；選不到那個包的造型
    await t.call(`app.setBallSkin('halo')`);
    await wait(3_000);
    const v0 = await t.call<{ skins: { id: string; pack: string }[]; packs: { id: string; css: string }[] }>(
      'app.ballSkins()',
    );
    const packId = v0.skins.find((x) => x.id === 'halo')?.pack ?? '';
    const css = v0.packs.find((p) => p.id === packId)?.css ?? '';
    await t.call(`app.skinCssBad(${JSON.stringify({ pack: packId, css, reason: '自動測試' })})`);
    await wait(3_000);
    const v1 = await t.call<{
      current: string;
      skins: { pack: string }[];
      problems: { pack: string; reason: string }[];
    }>('app.ballSkins()');
    const badCls = await skinClass();
    const pickBad = await t.callErr(`app.setBallSkin('halo')`);
    await t.call(`app.setBallSkin('ball')`);
    await wait(3_000);
    check(
      '38-13. 造型包的 style.css 檢查不過：當成讀不進來，球和設定頁一樣是白球、寫原因、選不到',
      !!css &&
        v1.current === 'ball' &&
        !v1.skins.some((x) => x.pack === packId) &&
        v1.problems.some((p) => p.pack === packId && p.reason.includes('自動測試')) &&
        !/ halo\b/.test(badCls) &&
        !!pickBad,
      { 目前: v1.current, 讀不進來: v1.problems, 球的class: badCls, 再選: pickBad },
    );
  }

  // 6a-5. 系統匣隱藏：播完隱藏動畫才藏起來，設定記住（重開後檢查 6a-6）
  await t.js('window.__pc = 0; true');
  ctx.ball.setHidden(true);
  await wait(1_800);
  const st = await t.call<{ ballHidden?: boolean }>('app.getSettings()');
  // 38-12. 球的位置、隱藏存進設定檔，不算「設定改了」：其他視窗不用重讀（UI-38 ⑫）
  const placePings = await t.js<number>('window.__pc');
  check('38-12. 球的隱藏存檔：其他視窗沒收到「設定改了」', st.ballHidden === true && placePings === 0, {
    通知: placePings,
  });
  check(
    '6a-5. 系統匣「隱藏懸浮球」：播完動畫後視窗藏起來，設定記住',
    !ctx.ball.state().visible && st.ballHidden === true,
    {
      看得到: ctx.ball.state().visible,
      設定: st.ballHidden,
    },
  );
}
