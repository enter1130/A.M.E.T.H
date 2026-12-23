// 自動測試：對話裡的卡片（填資料、修改任務、排隊的說明）、助理無法啟動時的卡片和停止、
// 助理重新啟動時本機 MCP 程式有沒有關掉、主視窗的頁面當掉
import fs from 'node:fs';
import path from 'node:path';
import type { ThreadSummary } from '@projecta/shared';
import { type Ctx, until, wait, type Check, type Tools } from './common.js';
import { blockWrites } from './block-writes.js';
import { openScreen, type Screen } from './screen.js';

const q = JSON.stringify;
const script = (name: string, args: unknown) => `TOOLCALLS ${q([{ name, args }])}`;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export async function phaseCards(ctx: Ctx, t: Tools, check: Check) {
  const thread = await t.call<string | null>('threads.getCurrent()');
  const made = new Set<string>();
  let ui = await openScreen(t, ctx.win);
  const fresh = async (text: string) => {
    await t.call('threads.setCurrent(null)');
    const r = await t.send(text);
    made.add(r.threadId);
    return r;
  };
  try {
    await inputCard(t, check, ui, fresh);
    await editTaskCard(ctx, t, check, ui, fresh);
    await agentDown(ctx, t, check, ui, fresh);
    await localPrograms(ctx, t, check);
    await ui.close();
    await pageCrash(ctx, t, check);
    ui = await openScreen(t, ctx.win);
    await openFails(ctx, t, check, ui, fresh);
  } finally {
    await ui.close();
    for (const id of made) await t.call(`threads.delete(${q(id)})`).catch(() => {});
    await t.call(`threads.setCurrent(${q(thread)})`);
    ctx.win.hide();
  }
}
type Fresh = (text: string) => Promise<{ runId: string; threadId: string }>;

/** 「需要你回答」的卡（31-1）；排在它後面的訊息寫在等什麼（34-1） */
async function inputCard(t: Tools, check: Check, ui: Screen, fresh: Fresh) {
  const { startFakeElicitMcp } = await import('../../../../../packages/core/src/testing/fake-elicit-mcp.js');
  const fake = await startFakeElicitMcp();
  const id = await t.call<string>(`mcp.save(${q({ name: 'Ask', type: 'url', url: fake.url })})`);
  try {
    await until(
      async () =>
        (await t.call<{ status?: { state: string } }[]>('mcp.list()')).some((m) => m.status?.state === 'connected'),
      20_000,
    );
    await t.call(`mcp.setToolPermission(${q(id)}, '*', 'allow')`);
    const r = await fresh(script('ask_pick_number', {}));
    await ui.waitFor(ui.el('.incard'), 20_000);
    const field = ui.el('.incard input');
    const bad = () => ui.read<string>(`${ui.el('.incard .infld .ferr')}?.textContent`);
    const can = () => ui.read<boolean>(`!${ui.el('.incard .btn.pri')}.disabled`);
    const empty = await can();
    await ui.fill(field, '99');
    await wait(300);
    const wrong = { 紅字: await bad(), 能送: await can() };
    await ui.fill(field, '7');
    await wait(300);
    const right = { 紅字: await bad(), 能送: await can() };

    const next = await t.send('排在後面的', r.threadId);
    await ui.waitFor(ui.el('.qwait'));
    const waiting = await ui.read<string>(`${ui.el('.qwait')}?.textContent`);
    await ui.click(ui.el('.incard .btn.pri', '送出'));
    const ev = await t.untilFinish(r.runId);
    const result = q(ev.flatMap((e) => (e.type === 'toolResult' ? [e.result] : [])));
    const after = (await t.untilFinish(next.runId)).at(-1);

    // 拒絕：工具收到「不回答」，回答接著做完
    const no = await fresh(script('ask_pick_number', {}));
    await ui.waitFor(ui.el('.incard'), 20_000);
    await ui.click(ui.el('.incard .btn', '拒絕'));
    const noEnd = (await t.untilFinish(no.runId)).at(-1);
    check(
      '31-1. 「需要你回答」的卡：沒填、填錯都不能送出，填錯在欄位下面說；送出後工具拿到填的；拒絕後回答接著做完',
      empty === false &&
        !!wrong['紅字'] &&
        wrong['能送'] === false &&
        !right['紅字'] &&
        right['能送'] === true &&
        result.includes('picked 7') &&
        noEnd?.type === 'finish' &&
        noEnd.reason === 'complete',
      { 填錯: wrong, 填對: right, 結果: result.slice(0, 120), 拒絕後: noEnd },
    );
    check(
      '34-1. 等你回答時再送一則：排隊的下面寫在等什麼；回答後輪到它',
      waiting === '上面的問題處理完才會輪到這則' && after?.type === 'finish' && after.reason === 'complete',
      { 說明: waiting, 後面那則: after },
    );
  } finally {
    await t.call(`mcp.delete(${q(id)})`).catch(() => {});
    await fake.close();
  }
}

/** 對話裡修改提醒（42-1）：卡片帶出原本的值、標出改了哪裡；按儲存存得進去 */
async function editTaskCard(ctx: Ctx, t: Tools, check: Check, ui: Screen, fresh: Fresh) {
  // 表單的時間只到分鐘
  const at = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 86_400_000).toISOString();
  const id = await t.call<string>(
    `tasks.save(${q({ name: '繳費', trigger: { kind: 'once', at }, action: { kind: 'remind', text: '繳電話費' } })})`,
  );
  const r = await fresh(script('updateTask', { id, text: '繳水費' }));
  await ui.waitFor(ui.el('.dcard'), 20_000);
  const card = {
    名稱: await ui.read<string>(`${ui.inRow('名稱', 'input')}?.value`),
    內容: await ui.read<string>(`${ui.inRow('提醒內容', 'input')}?.value`),
    原本: await ui.read<string>(`${ui.inRow('提醒內容', '.was')}?.textContent`),
  };
  await ui.click(ui.el('.dcard .btn.pri'));
  await t.untilFinish(r.runId);
  const saved = ctx.tasks.get(id);
  await t.call(`tasks.remove(${q(id)})`);
  check(
    '42-1. 對話裡修改提醒：卡片帶出原本的名稱和內容、寫原本是什麼；按了存得進去，時間不變',
    card['名稱'] === '繳費' &&
      card['內容'] === '繳水費' &&
      card['原本'] === '原本 繳電話費' &&
      saved?.action.kind === 'remind' &&
      saved.action.text === '繳水費' &&
      saved.trigger.kind === 'once' &&
      saved.trigger.at === at,
    { 卡片: card, 原本時間: at, 存了: saved && { name: saved.name, action: saved.action, trigger: saved.trigger } },
  );
}

/** 助理無法啟動（37-9）、這時卡片送不出去和按停止（31-2） */
async function agentDown(ctx: Ctx, t: Tools, check: Check, ui: Screen, fresh: Fresh) {
  const { host } = ctx;
  const one = await fresh(script('mastra_workspace_mkdir', { path: '/助理的資料夾/x' }));
  await ui.waitFor(ui.el('.card .btn.pri', '允許'), 20_000);
  const tips: string[] = [];
  const setTip = ctx.tray.setToolTip.bind(ctx.tray);
  ctx.tray.setToolTip = (s: string) => {
    tips.push(s);
    setTip(s);
  };
  const from = ctx.notes.length;
  host.restart(); // 清掉前面的當掉紀錄
  await t.untilStatus('running', 15_000);
  for (let i = 0; i < 3; i++) {
    const p = host.pid;
    ctx.debug('debug.crash').catch(() => {});
    await until(() => host.pid !== p && (host.status === 'running' || host.status === 'failed'), 10_000);
  }
  await wait(1_000);
  const ball = await ctx.ball.win?.webContents.executeJavaScript(`document.querySelector('.bot')?.className ?? ''`);
  const note = ctx.notes.slice(from).find((n) => n.title === '助理無法啟動');
  const down = host.status;

  await ui.click(ui.el('.card .btn.pri', '允許'));
  await ui.waitFor(ui.el('.card .warn'), 5_000);
  const why = await ui.read<string>(`${ui.el('.card .warn')}?.textContent`);
  const again = await ui.read<boolean>(`!${ui.el('.card .btn.pri', '允許')}.disabled`);
  await ui.click(ui.el('.send.stop'));
  await wait(500);
  const stopped = await ui.read<string>(`document.querySelector('.agst.on')?.textContent`);
  const cardLeft = await ui.has(ui.el('.card .btn.pri', '允許'));

  await t.call('app.restartAgent()');
  const back = await t.untilStatus('running', 15_000);
  await wait(500);
  const ball2 = await ctx.ball.win?.webContents.executeJavaScript(`document.querySelector('.bot')?.className ?? ''`);
  const tipAfter = tips.at(-1);
  delete (ctx.tray as { setToolTip?: unknown }).setToolTip;
  check(
    '37-9. 助理無法啟動：跳通知、球是出錯的樣子、系統匣提示寫出來；重新啟動後都恢復',
    down === 'failed' &&
      note?.body === '點這裡打開主視窗，按「重新啟動」' &&
      / err\b/.test(String(ball)) &&
      tips.some((x) => x.includes('助理無法啟動')) &&
      back !== null &&
      !/ err\b/.test(String(ball2)) &&
      !tipAfter?.includes('助理無法啟動'),
    { 狀態: down, 通知: note?.body, 球: ball, 系統匣: tips, 恢復後: ball2 },
  );
  // 還在等的那則：助理回來後按得下去
  if (await ui.has(ui.el('.card .btn', '拒絕'))) await ui.click(ui.el('.card .btn', '拒絕'));
  const end = (await t.untilFinish(one.runId, 10_000)).at(-1);
  check(
    '31-2. 助理無法啟動時按卡片：卡片留著、寫原因、可以再按；按停止時寫著助理無法啟動、卡片不會不見；恢復後處理得完',
    !!why && again === true && cardLeft && !!stopped?.startsWith('助理無法啟動') && end?.type === 'finish',
    { 原因: why, 可以再按: again, 按停止後: stopped, 卡片還在: cardLeft, 最後: end },
  );
}

/**
 * 助理重新啟動（App 結束也是同一個做法：關掉 Agent）、刪除伺服器時，本機 MCP 程式要跟著結束（36-7）。
 * 兩種程式：連線斷了自己結束的、不會自己結束的
 */
async function localPrograms(ctx: Ctx, t: Tools, check: Check) {
  const run = async (stay: boolean) => {
    const file = path.join(ctx.userData, 'selftest-mcp.pid');
    const id = await t.call<string>(
      `mcp.save(${q({
        name: 'Pid',
        type: 'local',
        command: process.execPath,
        args: [path.join(import.meta.dirname, 'fake-mcp.js')],
        secrets: { ELECTRON_RUN_AS_NODE: '1', FAKE_PIDFILE: file, ...(stay ? { FAKE_STAY: '1' } : {}) },
      })})`,
    );
    const connected = async () =>
      (await t.call<{ id: string; status?: { state: string } }[]>('mcp.list()')).find((m) => m.id === id)?.status
        ?.state === 'connected';
    const pids: number[] = [];
    try {
      await until(connected, 20_000);
      pids.push(Number(fs.readFileSync(file, 'utf8')));
      const before = alive(pids[0]!);
      await t.call('app.restartAgent()');
      const gone = await until(() => !alive(pids[0]!), 8_000);
      await t.untilStatus('running', 15_000);
      await until(connected, 20_000);
      pids.push(Number(fs.readFileSync(file, 'utf8')));
      await t.call(`mcp.delete(${q(id)})`);
      const gone2 = await until(() => !alive(pids[1]!), 8_000);
      return { 開著: before, 重新啟動後結束: gone, 刪除後結束: gone2 };
    } finally {
      // 沒結束的不要留在電腦上
      for (const p of pids) if (alive(p)) process.kill(p);
      fs.rmSync(file, { force: true });
    }
  };
  const normal = await run(false);
  const stay = await run(true);
  check(
    '36-7. 本機 MCP 程式：助理重新啟動（App 結束）、刪除伺服器時都會跟著結束，不自己結束的也是',
    [normal, stay].every((x) => Object.values(x).every(Boolean)),
    { 自己結束的: normal, 不自己結束的: stay },
  );
}

/** 主視窗的頁面當掉（10-1）：自己重新載入、回到原本的對話 */
async function pageCrash(ctx: Ctx, t: Tools, check: Check) {
  const wc = ctx.win.webContents;
  const r = await t.send('當掉前的提問');
  await t.untilFinish(r.runId);
  const gone = new Promise<string>((ok) => wc.once('render-process-gone', (_e, d) => ok(d.reason)));
  wc.forcefullyCrashRenderer();
  const reason = await gone;
  await t.ready();
  const shown = await until(() => t.js<boolean>(`document.body.innerText.includes('當掉前的提問')`), 5_000);
  const list = await t.call<ThreadSummary[]>('threads.list()');
  await t.call(`threads.delete(${q(r.threadId)})`);
  check(
    '10-1. 主視窗的頁面當掉：自己重新載入，回到原本的對話',
    reason === 'crashed' && shown && list.some((x) => x.id === r.threadId),
    { 當掉: reason, 對話還在: shown },
  );
}

/** 對話頁按了沒成功（38-8）：原因寫在輸入框上面那一行，下一次做成了就清掉 */
async function openFails(ctx: Ctx, t: Tools, check: Check, ui: Screen, fresh: Fresh) {
  const r = await fresh('打不開的那段');
  await t.untilFinish(r.runId);
  await t.call('threads.setCurrent(null)');
  const row = ui.el('.side .th');
  const line = () => ui.read<string>(`document.querySelector('.agst.on')?.textContent`);
  const restore = blockWrites(path.join(ctx.userData, 'profiles.json'));
  await ui.click(row);
  await until(async () => !!(await line()), 3_000);
  const why = await line();
  const stayed = (await t.call<string | null>('threads.getCurrent()')) === null;
  restore();
  await ui.click(row);
  await until(async () => (await t.call('threads.getCurrent()')) === r.threadId, 3_000);
  await wait(200);
  const after = await line();
  check(
    '38-8. 打不開對話時：留在原本的地方，原因寫在輸入框上面；再按一次打開了，原因就不見',
    why === '打不開這段對話：存不進去，檔案可能正被別的程式使用，或沒有寫入的權限' && stayed && !after,
    { 原因: why, 留在原本的: stayed, 打開後: after },
  );
}
