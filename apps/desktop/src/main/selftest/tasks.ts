// 自動測試：任務（第 5 階段）
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { pad2, ymd, type ChatEvent } from '@projecta/shared';
import { type Ctx, wait, type Check, type Tools } from './common.js';

/**
 * 第 5 階段：提醒和背景執行（07 §5、09 §9）。通知不真的跳出：Main 在自動測試時記下來（ctx.notes），click() 等於點通知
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
  const untilNote = async (n: number, ms = 6_000) => {
    const t0 = Date.now();
    while (ctx.notes.length < n && Date.now() - t0 < ms) await wait(100);
    return ctx.notes.length >= n;
  };
  type Row = { id: string; text: string; status: string; threadTitle?: string | null };

  // 5-1. 在對話中建立提醒（2 秒後）→ 到點通知 → 清單裡沒有了
  await t.call('threads.setCurrent(null)');
  const n0 = ctx.notes.length;
  const tc0 = await t.js<number>('window.__tc');
  const r1 = await runWith(script([{ name: 'createReminder', args: { at: local(2_000), text: '喝水' } }]));
  const res1 = results(r1.ev)[0] ?? {};
  const list1 = await t.call<Row[]>('tasks.list()');
  const tc1 = await t.js<number>('window.__tc');
  const fired = await untilNote(n0 + 1);
  const note1 = ctx.notes[n0];
  const list1b = await t.call<Row[]>('tasks.list()');
  check(
    '5-1. 在對話中建立提醒：存起來、畫面收到變動；時間到發通知「提醒：喝水」，清單裡就沒有了',
    typeof res1.id === 'string' &&
      list1.length === 1 &&
      list1[0]?.text === '喝水' &&
      list1[0]?.status === 'pending' &&
      tc1 > tc0 &&
      fired &&
      note1?.title === '提醒' &&
      note1?.body === '喝水' &&
      list1b.length === 0,
    { 工具結果: res1, 清單: list1, 通知: note1 && { title: note1.title, body: note1.body } },
  );

  // 5-2. 時間已經過了、沒有內容：擋下，原因交回模型
  const r2 = await runWith(
    script([
      { name: 'createReminder', args: { at: local(-60_000), text: '過去' } },
      { name: 'createReminder', args: { at: local(60_000), text: ' ' } },
    ]),
  );
  const res2 = results(r2.ev);
  const list2 = await t.call<Row[]>('tasks.list()');
  check(
    '5-2. 時間已經過了、內容空白：擋下，看得懂的原因交回模型',
    // 失敗的那一步，結果就是原因那句話（工具丟錯，Mastra 標準）
    /已經過了/.test(String(res2[0])) && /不能空白/.test(String(res2[1])) && list2.length === 0,
    res2,
  );

  // 5-3. 刪除提醒（deleteTask，09 §29）：工具要確認（危險等級，拒絕就不刪）；設定頁的取消不用確認
  const r3 = await runWith(
    script([
      { name: 'createReminder', args: { at: local(3_600_000), text: '開會' } },
      { name: 'createReminder', args: { at: local(7_200_000), text: '繳電話費' } },
    ]),
  );
  const ids = results(r3.ev).map((x) => String(x.id));
  const deny = await runWith(script([{ name: 'deleteTask', args: { id: ids[0] } }]), 'deny', r3.threadId);
  const afterDeny = await t.call<Row[]>('tasks.list()');
  await runWith(script([{ name: 'deleteTask', args: { id: ids[0] } }]), 'allow', r3.threadId);
  const afterAllow = await t.call<Row[]>('tasks.list()');
  const card = deny.ev.find((e) => e.type === 'approvalRequired');
  await t.call(`tasks.cancel(${JSON.stringify(ids[1])})`);
  const afterUi = await t.call<Row[]>('tasks.list()');
  check(
    '5-3. 刪除提醒：工具要先確認（危險等級，卡片寫名稱和時間；拒絕就不刪）；設定頁的取消直接取消',
    card?.type === 'approvalRequired' &&
      card.level === 'danger' &&
      /開會/.test(card.reason) &&
      afterDeny.length === 2 &&
      afterAllow.map((x) => x.text).join() === '繳電話費' &&
      afterUi.length === 0 &&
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
  const rb = await runWith(
    script([
      { name: 'createReminder', args: { at: local(2_000), text: '繳電話費' } },
      { name: 'createReminder', args: { at: local(3_600_000), text: '之後的' } },
    ]),
  );
  await t.call(`profiles.setCurrent(${JSON.stringify(a.id)})`);
  const n4 = ctx.notes.length;
  const fired4 = await untilNote(n4 + 1);
  const note4 = ctx.notes[n4];
  note4?.click();
  await wait(800);
  const curP = await t.call<{ id: string }>('profiles.getCurrent()');
  const curT = await t.call<string | null>('threads.getCurrent()');
  await t.call(`profiles.setCurrent(${JSON.stringify(a.id)})`);
  await t.call(`profiles.delete(${JSON.stringify(bid)})`);
  const tasksJson = JSON.parse(fs.readFileSync(path.join(ctx.userData, 'tasks.json'), 'utf8')) as {
    tasks: { profileId: string }[];
  };
  check(
    '5-4. 別的個人檔案的提醒：通知「提醒（私人）」；點了切到那個個人檔案、打開那個對話；刪除個人檔案時它的任務一起刪',
    fired4 &&
      note4?.title === '提醒（私人）' &&
      curP.id === bid &&
      curT === rb.threadId &&
      !tasksJson.tasks.some((x) => x.profileId === bid),
    { 通知: note4 && { title: note4.title, body: note4.body }, 切到: curP.id === bid, 對話: curT === rb.threadId },
  );

  // 5-5. 暫停通知：到點先不發，恢復時一次發出
  ctx.scheduler.pause();
  const n5 = ctx.notes.length;
  await runWith(script([{ name: 'createReminder', args: { at: local(1_500), text: '暫停中到點' } }]));
  await wait(2_500);
  const during = ctx.notes.length - n5;
  const left = ctx.scheduler.pauseLeftMinutes();
  ctx.scheduler.resume();
  check(
    '5-5. 暫停通知 1 小時：到點先不發；恢復時一次發出',
    during === 0 && left > 55 && ctx.notes[n5]?.body === '暫停中到點',
    { 暫停中: during, 剩幾分: left, 恢復後: ctx.notes[n5]?.body },
  );

  // 5-6. 按 ✕：視窗只是隱藏，App 還在、計時照常；系統匣有圖示
  ctx.win.close();
  await wait(300);
  const hidden = !ctx.win.isDestroyed() && !ctx.win.isVisible();
  const n6 = ctx.notes.length;
  await runWith(script([{ name: 'createReminder', args: { at: local(1_500), text: '視窗關著' } }]));
  const fired6 = await untilNote(n6 + 1);
  check(
    '5-6. 按 ✕ 只是隱藏：App 還在、提醒照常通知；系統匣有圖示',
    hidden && fired6 && ctx.notes[n6]?.body === '視窗關著' && !ctx.tray.isDestroyed() && ctx.trayIconOk,
    { 隱藏: hidden, 通知: ctx.notes[n6]?.body },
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

  // 19-4. 對話中建立任務（09 §19 步驟 4）：助理叫 createTask → 畫面上的「建立任務」卡帶出內容（讀確認機制送來的，不是工具的原始參數；
  // 12/01 使用者試用時卡片沒帶出內容，單元測試沒測到畫面接起來這段）→ 按「建立」才存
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
        const c = document.querySelector('.tkdraft');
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
    if (card) await t.js(`document.querySelector('.tkdraft .btn.pri')?.click()`);
    else {
      const ask = (await t.eventsOf(r.runId)).find((e) => e.type === 'approvalRequired');
      if (ask?.type === 'approvalRequired')
        await t.call(`chat.respondApproval(${JSON.stringify(ask.toolCallId)}, 'deny')`);
    }
    await t.untilFinish(r.runId);
    const saved = ctx.tasks.listFor(pid).find((x) => x.name === '每週整理');
    // 建好之後問助理：「查看提醒和任務」要查得到這個任務（2026-12-01 使用者問「有哪些任務」，查詢工具只回單次提醒）
    const listed = saved ? results((await runWith(script([{ name: 'listReminders', args: {} }]))).ev)[0] : undefined;
    const inList = ((listed?.reminders ?? []) as { id: string; type?: string; time?: string }[]).find(
      (x) => x.id === saved?.id,
    );
    if (saved) ctx.tasks.remove(saved.id, pid);
    check(
      '19-4b. 建好的任務，助理用「查看提醒和任務」查得到（類型「任務」、時間「每週五 16:00」）',
      inList?.type === '任務' && inList.time === '每週五 16:00',
      { 查到: inList ?? listed },
    );
    check(
      '19-4. 對話中建立任務：「建立任務」卡帶出內容（每週五 16:00、讓助理做事、指令），按「建立」才存',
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

  // 19-5. 任務卡（09 §19 決定 ⑤）：手動的任務用 chat.send 帶任務 ID、不寫補充 → 提問是「執行「名稱」」、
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
    const msgs = await t.call<{ role: string; text: string; taskCard?: { name: string } }[]>(
      `threads.get(${JSON.stringify(r.threadId)})`,
    );
    const run = ctx.tasks.get(card.id)?.runs?.[0];
    ctx.tasks.remove(card.id, pid);
    check(
      '19-5. 任務卡：在目前的對話裡跑，提問「執行「名稱」」、畫面上「執行任務：名稱」、記一筆完成、重開對話讀得回來',
      msgs[0]?.text === '執行「卡片測試」' &&
        line === '執行任務：卡片測試' &&
        run?.status === 'done' &&
        run.threadId === r.threadId &&
        msgs.find((m) => m.role === 'assistant')?.taskCard?.name === '卡片測試',
      { 提問: msgs[0]?.text, 畫面: line, 執行紀錄: run, 紀錄裡: msgs.find((m) => m.role === 'assistant')?.taskCard },
    );
  }

  // 收尾：刪掉這段的對話；留一個「關掉 App 時還沒到點」的提醒，重開後檢查「錯過」（phaseRestart）
  const rm = await runWith(script([{ name: 'createReminder', args: { at: local(1_500), text: '關掉時還沒到' } }]));
  ctx.scheduler.stop(); // 這次不讓它響
  for (const id of created) await t.call(`threads.delete(${JSON.stringify(id)})`).catch(() => {});
  void rm;
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
  await wait(1_600);
}
