// 自動測試：任務（第 5 階段）
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { pad2, ymd, type ChatEvent } from '@projecta/shared';
import { type Ctx, wait, type Check, type Tools } from './common.js';

/**
 * 第 5 階段：提醒（只提醒的任務）和背景執行（07 §5、09 §9）。通知不真的跳出：Main 在自動測試時記下來（ctx.notes），click() 等於點通知
 */
export async function phaseTasks(ctx: Ctx, t: Tools, check: Check) {
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  const created = new Set<string>();
  /** 本地時間，例如 2026-11-27T15:00:05（模型給的格式） */
  const local = (ms: number) => {
    const d = new Date(Date.now() + ms);
    return `${ymd(d)}T${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  };
  const script = (calls: { name: string; args: unknown }[]) => `TOOLCALLS ${JSON.stringify(calls)}`;
  /**
   * 單次的提醒：助理叫 createTask（名稱和提醒內容都是 text）；runWith 會在「新增任務」卡上按「新增」。
   * 一次送出只放一個（同時兩張卡是已知限制）；幾秒後到點的至少給 3 秒，按「新增」時時間還沒過
   */
  const remind = (ms: number, text: string) => ({
    name: 'createTask',
    args: { name: text, schedule: 'once', time: local(ms), action: 'remind', text },
  });
  const runWith = async (text: string, decide: 'allow' | 'deny' = 'allow', threadId?: string) => {
    const r = await t.send(text, threadId);
    created.add(r.threadId);
    const answered = new Set<string>();
    const t0 = Date.now();
    for (;;) {
      const ev = await t.eventsOf(r.runId);
      if (ev.some((e) => e.type === 'finish') || Date.now() - t0 > 20_000) return { ...r, ev };
      for (const e of ev)
        if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
          answered.add(e.toolCallId);
          await t.call(`chat.respondApproval(${JSON.stringify(e.toolCallId)}, ${JSON.stringify(decide)})`);
        }
      await wait(80);
    }
  };
  const results = (ev: ChatEvent[]) =>
    ev.flatMap((e) => (e.type === 'toolResult' ? [e.result as Record<string, unknown>] : []));
  /** from 之後、標題這樣開頭的通知（對話等你確認也會發通知，不能拿最新一則） */
  const noteAfter = (from: number, title: string) => ctx.notes.slice(from).find((n) => n.title.startsWith(title));
  const untilNote = async (from: number, title: string, ms = 6_000) => {
    const t0 = Date.now();
    while (!noteAfter(from, title) && Date.now() - t0 < ms) await wait(100);
    return noteAfter(from, title);
  };
  type Row = { task: { id: string; name: string; status: string }; threadTitle?: string | null };
  const rows = () => t.call<Row[]>('tasks.list()');
  const waiting = async () => (await rows()).filter((x) => x.task.status === 'pending');

  // 5-1. 在對話中建立提醒（2 秒後）→ 到點通知 → 移到已結束
  await t.call('threads.setCurrent(null)');
  const n0 = ctx.notes.length;
  const tc0 = await t.js<number>('window.__tc');
  const r1 = await runWith(script([remind(3_000, '喝水')]));
  const res1 = results(r1.ev)[0] ?? {};
  const list1 = await rows();
  const tc1 = await t.js<number>('window.__tc');
  const note1 = await untilNote(n0, '提醒：喝水');
  const list1b = await rows();
  // 通知發出去才記「完成」（07 §5.5）
  const run1 = list1[0] ? ctx.tasks.get(list1[0].task.id)?.runs?.[0]?.status : undefined;
  check(
    '5-1. 在對話中建立提醒：跳「新增任務」卡、按新增才存、畫面收到變動；時間到發通知「提醒：喝水」（名稱和內容一樣時內文空白），移到已結束',
    r1.ev.some((e) => e.type === 'approvalRequired' && e.toolName === 'createTask') &&
      res1.name === '喝水' &&
      list1.length === 1 &&
      list1[0]?.task.name === '喝水' &&
      list1[0]?.task.status === 'pending' &&
      tc1 > tc0 &&
      note1?.title === '提醒：喝水' &&
      note1?.body === '' &&
      list1b.length === 1 &&
      list1b[0]?.task.status === 'ended' &&
      run1 === 'done',
    { 工具結果: res1, 清單: list1, 通知: note1 && { title: note1.title, body: note1.body }, 執行紀錄: run1 },
  );

  // 5-2. 時間已經過了：卡片上按「新增」存不了，卡片帶著原因再跳一次（UI-31）；按取消就沒有建立
  const r2 = await t.send(script([remind(-60_000, '過去')]));
  created.add(r2.threadId);
  const cardsOf = async () => (await t.eventsOf(r2.runId)).flatMap((e) => (e.type === 'approvalRequired' ? [e] : []));
  const untilCards = async (n: number) => {
    const t0 = Date.now();
    while ((await cardsOf()).length < n && Date.now() - t0 < 10_000) await wait(80);
    return cardsOf();
  };
  const first = (await untilCards(1))[0];
  if (first) await t.call(`chat.respondApproval(${JSON.stringify(first.toolCallId)}, 'allow')`);
  const again = (await untilCards(2))[1];
  if (again) await t.call(`chat.respondApproval(${JSON.stringify(again.toolCallId)}, 'deny')`);
  await t.untilFinish(r2.runId);
  const list2 = await waiting();
  check(
    '5-2. 時間已經過了：按「新增」存不了，卡片帶著原因再跳一次；取消後沒有建立',
    /已經過了/.test(again?.problem ?? '') && list2.length === 0,
    { 原因: again?.problem ?? null, 等待中: list2.length },
  );

  // 5-3. 刪除（deleteTask，09 §29）：工具要確認（危險等級，拒絕就不刪）；設定頁的刪除由畫面確認，都是真的刪掉
  const r3 = await runWith(script([remind(3_600_000, '開會')]));
  await runWith(script([remind(7_200_000, '繳電話費')]), 'allow', r3.threadId);
  const ids = ['開會', '繳電話費'].map(async (n) => (await waiting()).find((x) => x.task.name === n)?.task.id ?? '');
  const [id0, id1] = await Promise.all(ids);
  const deny = await runWith(script([{ name: 'deleteTask', args: { id: id0 } }]), 'deny', r3.threadId);
  const afterDeny = await waiting();
  await runWith(script([{ name: 'deleteTask', args: { id: id0 } }]), 'allow', r3.threadId);
  const afterAllow = await waiting();
  const card = deny.ev.find((e) => e.type === 'approvalRequired');
  await t.call(`tasks.remove(${JSON.stringify(id1)})`);
  const afterUi = await waiting();
  check(
    '5-3. 刪除：工具要先確認（危險等級，卡片寫「刪除任務」、名稱和時間；拒絕就不刪）；設定頁的刪除直接刪掉；刪掉的不留在檔案裡',
    card?.type === 'approvalRequired' &&
      card.level === 'danger' &&
      /^刪除任務「開會」/.test(card.reason) &&
      afterDeny.length === 2 &&
      afterAllow.map((x) => x.task.name).join() === '繳電話費' &&
      afterUi.length === 0 &&
      !ctx.tasks.get(id0!) &&
      !ctx.tasks.get(id1!) &&
      (await t.js<number>('window.__tc')) > tc1,
    {
      確認卡: card?.type === 'approvalRequired' ? card.reason : null,
      拒絕後: afterDeny.length,
      允許後: afterAllow.length,
    },
  );

  // 5-4. 別的個人檔案的提醒：通知加名稱；點了切到那個個人檔案、打開那個對話；刪除個人檔案時任務一起刪
  const a = await t.call<{ id: string }>('profiles.getCurrent()');
  const bid = await t.call<string>(
    `profiles.create(${JSON.stringify({ name: '私人', type: 'personal', color: 'green' })})`,
  );
  await t.call(`profiles.setCurrent(${JSON.stringify(bid)})`);
  // 1 小時後的先建，3 秒後到點的最後建（建完馬上開始等通知）
  const later = await runWith(script([remind(3_600_000, '之後的')]));
  const rb = await runWith(script([remind(3_000, '繳電話費')]), 'allow', later.threadId);
  await t.call(`profiles.setCurrent(${JSON.stringify(a.id)})`);
  const n4 = ctx.notes.length;
  const note4 = await untilNote(n4, '提醒：繳電話費');
  note4?.click();
  await wait(800);
  const curP = await t.call<{ id: string }>('profiles.getCurrent()');
  const curT = await t.call<string | null>('threads.getCurrent()');
  // 個人檔案選單換個人檔案（UI-37 ⑧）：交給主視窗，沒有改到一半的設定就直接換
  await t.call(`profiles.switchTo(${JSON.stringify(a.id)})`);
  const t0s = Date.now();
  const curId = async () => (await t.call<{ id: string }>('profiles.getCurrent()')).id;
  while ((await curId()) !== a.id && Date.now() - t0s < 3_000) await wait(100);
  const switched = (await curId()) === a.id;
  await t.call(`profiles.setCurrent(${JSON.stringify(a.id)})`);
  await t.call(`profiles.delete(${JSON.stringify(bid)})`);
  const tasksJson = JSON.parse(fs.readFileSync(path.join(ctx.userData, 'tasks.json'), 'utf8')) as {
    tasks: { profileId: string }[];
  };
  check(
    '5-4. 別的個人檔案的提醒：通知「提醒：繳電話費（私人）」；點了切到那個個人檔案、打開那個對話；個人檔案選單換回來；刪除個人檔案時它的任務一起刪',
    note4?.title === '提醒：繳電話費（私人）' &&
      curP.id === bid &&
      curT === rb.threadId &&
      switched &&
      !tasksJson.tasks.some((x) => x.profileId === bid),
    {
      通知: note4 && { title: note4.title, body: note4.body },
      切到: curP.id === bid,
      對話: curT === rb.threadId,
      選單換回: switched,
    },
  );

  // 5-5. 暫停通知：到點先不發，恢復時一次發出
  ctx.notifier.pause();
  const n5 = ctx.notes.length;
  await runWith(script([remind(3_000, '暫停中到點')]));
  await wait(4_000);
  const during = ctx.notes.length - n5;
  const left = ctx.notifier.pauseLeftMinutes();
  const id5 = (await rows()).find((x) => x.task.name === '暫停中到點')?.task.id ?? '';
  const runDuring = ctx.tasks.get(id5)?.runs?.[0]?.status ?? null;
  ctx.notifier.resume();
  const note5 = noteAfter(n5, '提醒：暫停中到點');
  const runAfter = ctx.tasks.get(id5)?.runs?.[0]?.status ?? null;
  check(
    '5-5. 暫停通知 1 小時：到點先不發、還沒記「完成」；恢復時一次發出、這時才記',
    during === 0 && left > 55 && !!note5 && runDuring === null && runAfter === 'done',
    {
      暫停中: during,
      剩幾分: left,
      恢復後: ctx.notes.slice(n5).map((n) => n.title),
      暫停中的紀錄: runDuring,
      恢復後的紀錄: runAfter,
    },
  );

  // 5-6. 按 ✕：視窗只是隱藏，App 還在、計時照常；系統匣有圖示
  ctx.win.close();
  await wait(300);
  const hidden = !ctx.win.isDestroyed() && !ctx.win.isVisible();
  const n6 = ctx.notes.length;
  await runWith(script([remind(3_000, '視窗關著')]));
  const note6 = await untilNote(n6, '提醒：視窗關著');
  check(
    '5-6. 按 ✕ 只是隱藏：App 還在、提醒照常通知；系統匣有圖示',
    hidden && !!note6 && !ctx.tray.isDestroyed() && ctx.trayIconOk,
    { 隱藏: hidden, 通知: ctx.notes.slice(n6).map((n) => n.title) },
  );

  // 5-8. 開機自動啟動：設定會存；dev 模式不寫進系統的開機項目
  await t.call('app.setLaunchAtLogin(true)');
  const st = await t.call<{ launchAtLogin: boolean }>('app.getSettings()');
  const sys = app.getLoginItemSettings().openAtLogin;
  await t.call('app.setLaunchAtLogin(false)');
  check(
    '5-8. 開機自動啟動：設定會存；開發模式不寫進系統的開機項目',
    st.launchAtLogin === true && (app.isPackaged || sys === false),
    { 設定: st.launchAtLogin, 系統: sys },
  );

  // 19-3. 讓助理做事（任務第二版，09 §19 步驟 3）：時間到 → Main 開新對話（固定標題、記任務）照 chat.send 送出 → 做完記一筆、通知；
  // 不靠任何視窗（主視窗沒在看這個對話）
  {
    const pid = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    const notesBefore = ctx.notes.length;
    const task = ctx.tasks.save(pid, null, {
      name: '自動測試任務',
      trigger: { kind: 'once', at: new Date(Date.now() + 1_500).toISOString() },
      action: { kind: 'run', prompt: '任務的指令' },
    });
    ctx.scheduler.reschedule();
    const t0 = Date.now();
    while (ctx.tasks.get(task.id)?.runs?.[0]?.status !== 'done' && Date.now() - t0 < 20_000) await wait(150);
    const run = ctx.tasks.get(task.id)?.runs?.[0];
    const list = await t.call<{ id: string; title: string; task?: { id: string } }[]>('threads.list()');
    const th = list.find((x) => x.id === run?.threadId);
    const note = ctx.notes.slice(notesBefore).find((n) => n.title.startsWith('任務完成：自動測試任務'));
    if (run?.threadId) created.add(run.threadId);
    ctx.tasks.remove(task.id, pid);
    check(
      '19-3. 讓助理做事：時間到開新對話（標題「名稱（月/日）」、記著任務）、跑完記「完成」、發「任務完成」通知；不靠視窗',
      run?.status === 'done' &&
        !!th &&
        /^自動測試任務（\d+\/\d+）$/.test(th.title) &&
        th.task?.id === task.id &&
        !!note,
      { 執行紀錄: run, 對話標題: th?.title, 通知: note?.title },
    );
  }

  // 19-4. 對話中建立任務（09 §19 步驟 4）：助理叫 createTask → 畫面上的「新增任務」卡帶出內容（讀確認機制送來的，不是工具的原始參數；
  // 12/01 使用者試用時卡片沒帶出內容，單元測試沒測到畫面接起來這段）→ 按「新增」才存
  {
    const args = {
      name: '每週整理',
      schedule: 'weekly',
      time: '16:00',
      weekdays: [5],
      action: 'run',
      text: '整理這週的週報',
    };
    type Card = { kind?: string; time?: string; days?: string[]; what?: string; text?: string };
    const pid = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    const before = ctx.tasks.listFor(pid).length;
    const r = await t.send(script([{ name: 'createTask', args }]));
    created.add(r.threadId);
    const t0 = Date.now();
    let card = null as Card | null;
    while (!card && Date.now() - t0 < 10_000) {
      card = await t.js<Card | null>(`(() => {
        const c = document.querySelector('.dcard');
        if (!c) return null;
        return {
          kind: c.querySelector('[aria-label="重複"] button.on')?.textContent,
          time: c.querySelector('.pkfld[aria-label="時間"]')?.textContent?.trim(),
          days: [...c.querySelectorAll('.days button.on')].map((b) => b.textContent),
          what: c.querySelector('[aria-label="做什麼"] button.on')?.textContent,
          text: c.querySelector('textarea')?.value,
        };
      })()`);
      if (!card) await wait(100);
    }
    // 找不到卡片：記下畫面當時的樣子（看的是哪個對話、有哪些步驟和卡片），再把確認回掉，不拖累後面的檢查
    const seen = card
      ? null
      : await t.js<unknown>(`(() => ({
          steps: [...document.querySelectorAll('.st .nm')].map((x) => x.textContent),
          cards: [...document.querySelectorAll('.card')].map((x) => x.className),
          title: document.querySelector('.chd b, header b')?.textContent ?? null,
          text: document.body.innerText.replace(/\\s+/g, ' ').slice(0, 300),
          u: [...document.querySelectorAll('.u')].map((x) => x.textContent).slice(-3),
        }))()`);
    const current = await t.call<string | null>('threads.getCurrent()');
    // 另一個視窗（小面板）改了指令：這張卡跟著變，按「新增」存的是改過的（欄位放在 Main，全面檢查）
    const OTHER = '整理這週的週報，列三點';
    let synced = false;
    if (card) {
      const ask = (await t.eventsOf(r.runId)).find((e) => e.type === 'approvalRequired');
      if (ask?.type === 'approvalRequired')
        await t.call(
          `chat.setCardDraft(${JSON.stringify({ toolCallId: ask.toolCallId, field: 'text', value: OTHER, from: 'panel' })})`,
        );
      const t1 = Date.now();
      while (!synced && Date.now() - t1 < 5_000) {
        synced = await t.js<boolean>(`document.querySelector('.dcard textarea')?.value === ${JSON.stringify(OTHER)}`);
        if (!synced) await wait(100);
      }
      await t.js(`document.querySelector('.dcard .btn.pri')?.click()`);
    } else {
      const ask = (await t.eventsOf(r.runId)).find((e) => e.type === 'approvalRequired');
      if (ask?.type === 'approvalRequired')
        await t.call(`chat.respondApproval(${JSON.stringify(ask.toolCallId)}, 'deny')`);
    }
    await t.untilFinish(r.runId);
    const saved = ctx.tasks.listFor(pid).find((x) => x.name === '每週整理');
    // 建好之後問助理：「查看任務」要查得到這個任務（2026-12-01 使用者問「有哪些任務」，查詢工具只回單次提醒）
    const listed = saved ? results((await runWith(script([{ name: 'listTasks', args: {} }]))).ev)[0] : undefined;
    const inList = ((listed?.tasks ?? []) as { id: string; what?: string; time?: string; status?: string }[]).find(
      (x) => x.id === saved?.id,
    );
    if (saved) ctx.tasks.remove(saved.id, pid);
    check(
      '19-4c. 主視窗和小面板開著同一張「新增任務」卡：另一邊改的指令這邊跟著變，按「新增」存的是改過的',
      synced && saved?.action.kind === 'run' && saved.action.prompt === OTHER,
      { 跟著變: synced, 存的指令: saved?.action.kind === 'run' ? saved.action.prompt : null },
    );
    check(
      '19-4b. 建好的任務，助理用「查看任務」查得到（讓助理做事、時間「每週五 16:00」、等待中）',
      inList?.what === '讓助理做事' && inList.time === '每週五 16:00' && inList.status === '等待中',
      { 查到: inList ?? listed },
    );
    check(
      '19-4. 對話中建立任務：「新增任務」卡帶出內容（每週五 16:00、讓助理做事、指令），按「新增」才存',
      card?.kind === '每週' &&
        card.time === '16:00' &&
        JSON.stringify(card.days) === '["五"]' &&
        card.what === '讓助理做事' &&
        card.text === '整理這週的週報' &&
        !!saved &&
        saved.trigger.kind === 'weekly' &&
        ctx.tasks.listFor(pid).length === before,
      { 卡片: card, 存了: saved?.trigger, 畫面: seen, 目前的對話是這次的: current === r.threadId },
    );
  }

  // 19-5. 任務卡（09 §19 決定 ⑤）：手動的任務用 chat.send 帶任務 ID、不寫補充 → 提問是任務的指令、
  // 主視窗畫面上回答最上面「執行任務：名稱」、執行紀錄記「完成」、重開對話讀得回來
  {
    const pid = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    const card = ctx.tasks.save(pid, null, {
      name: '卡片測試',
      trigger: { kind: 'manual' },
      action: { kind: 'run', prompt: '任務卡的指令' },
    });
    const r = await t.call<{ runId: string; threadId: string }>(
      `chat.send(${JSON.stringify({ text: '', task: card.id })})`,
    );
    created.add(r.threadId);
    await t.untilFinish(r.runId);
    await wait(300);
    const line = await t.js<string | null>(
      `[...document.querySelectorAll('.think .th0 span')].map((x) => x.textContent).find((x) => x.startsWith('執行任務：')) ?? null`,
    );
    const msgs = await t.call<{ role: string; text: string; asked?: { taskCard?: { name: string } } }[]>(
      `threads.get(${JSON.stringify(r.threadId)})`,
    );
    const run = ctx.tasks.get(card.id)?.runs?.[0];
    ctx.tasks.remove(card.id, pid);
    check(
      '19-5. 任務卡：在目前的對話裡跑，提問是任務的指令、畫面上「執行任務：名稱」、記一筆完成、重開對話讀得回來',
      msgs[0]?.text === '任務卡的指令' &&
        line === '執行任務：卡片測試' &&
        run?.status === 'done' &&
        run.threadId === r.threadId &&
        msgs[0]?.asked?.taskCard?.name === '卡片測試',
      { 提問: msgs[0]?.text, 畫面: line, 執行紀錄: run, 紀錄裡: msgs[0]?.asked?.taskCard?.name ?? null },
    );
  }

  // 40-1. 刪 Skill（UI-40）：確認時列得出指定它的任務；刪掉後重複的暫停、不能直接繼續；手動的按「馬上執行一次」
  //       記失敗、通知「指定的 Skill 已刪除」；存任務時指定不存在的 Skill 擋下（跟表單同一句）
  {
    const sid = await t.call<string>(
      `skills.save(${JSON.stringify({ name: '刪除測試', description: '測試用', instructions: '測試', references: [] })})`,
    );
    const act = { kind: 'run', prompt: '', skill: { id: sid } };
    const weekly = await t.call<string>(
      `tasks.save(${JSON.stringify({ name: '每週用它', trigger: { kind: 'weekly', time: '16:00', days: [5] }, action: act })})`,
    );
    const manual = await t.call<string>(
      `tasks.save(${JSON.stringify({ name: '手動用它', trigger: { kind: 'manual' }, action: act })})`,
    );
    const usage = await t.call<{ tasks: string[] }>(`skills.usage(${JSON.stringify(sid)})`);
    await t.call(`skills.delete(${JSON.stringify(sid)})`);
    const paused = ctx.tasks.get(weekly)?.paused === true;
    const resume = await t.callErr(`tasks.setPaused(${JSON.stringify(weekly)}, false)`);
    const n = ctx.notes.length;
    await t.call(`tasks.runNow(${JSON.stringify(manual)})`);
    const note = await untilNote(n, '任務失敗：手動用它');
    // 改那個任務（原本指定它）時擋下、說已刪除
    const saveErr = await t.callErr(
      `tasks.save(${JSON.stringify({ name: '每週用它', trigger: { kind: 'weekly', time: '17:00', days: [5] }, action: act })}, ${JSON.stringify(weekly)})`,
    );
    const me = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
    ctx.tasks.remove(weekly, me);
    ctx.tasks.remove(manual, me);
    check(
      '40-1. 刪 Skill：確認列出指定它的任務；重複的暫停、不能直接繼續；手動的執行時通知「指定的 Skill 已刪除」；存檔擋下',
      usage.tasks.join() === '每週用它,手動用它' &&
        paused &&
        /已刪除/.test(resume) &&
        note?.body === '指定的 Skill 已刪除' &&
        /指定的 Skill 已刪除/.test(saveErr),
      { 列出: usage.tasks, 暫停: paused, 繼續: resume, 通知: note ?? null, 存檔: saveErr },
    );
  }

  // 收尾：這段留下的任務（已結束的）、對話都刪掉；留一個「關掉 App 時還沒到點」的提醒，重開後檢查「錯過」（phaseRestart）
  const me = (await t.call<{ id: string }>('profiles.getCurrent()')).id;
  for (const x of ctx.tasks.listFor(me)) ctx.tasks.remove(x.id, me);
  const rm = await runWith(script([remind(3_000, '關掉時還沒到')]));
  ctx.scheduler.stop(); // 這次不讓它響
  for (const id of created) await t.call(`threads.delete(${JSON.stringify(id)})`).catch(() => {});
  void rm;
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
  await wait(3_100);
}
