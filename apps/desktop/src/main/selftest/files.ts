// 自動測試：本機檔案工具（3a）、附件、記憶
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { type ChatEvent, type ThreadSummary } from '@projecta/shared';
import { attachmentsDir, attachmentsRoot, makeCjkPdf, makePdf, startFakeLlm } from '@projecta/shared/node';
import { type Ctx, wait, type Check, type Tools, fin } from './common.js';

/**
 * 3a：本機檔案工具（09 §7）。檔案放在系統暫存資料夾裡自己的一個資料夾（不在 App 資料夾、不碰使用者的檔案）；
 * 要移到資源回收筒的檔名都有 projectA-selftest，看得出來是測試留下的
 */
export async function phase3a(ctx: Ctx, t: Tools, check: Check) {
  const ws = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'projectA-selftest-files-')));
  const dl = path.join(ws, '下載');
  fs.mkdirSync(dl);
  for (const n of ['發票1.pdf', '發票2.pdf']) fs.writeFileSync(path.join(dl, n), 'x');
  fs.writeFileSync(path.join(dl, '報價單.pdf'), makeCjkPdf('台灣夜市報價單'));
  const trashName = `projectA-selftest-刪除測試-${Date.now()}.txt`;
  fs.writeFileSync(path.join(dl, trashName), '測試用，可以刪掉');
  const outside = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'projectA-selftest-outside-')));
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'OUTSIDE-CONTENT-7Q');
  // Workspace 樹裡的路徑（09 §24）：授權資料夾掛在 /資料夾名稱
  const tree = (p: string) =>
    `/${path.basename(ws)}/${path.relative(ws, p).split(path.sep).join('/')}`.replace(/\/$/, '');
  // 跑完把這段建立的對話刪掉、目前的對話設回來（後面的「重開後還在」檢查只看原本那個對話）
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  const created = new Set<string>();
  const script = (calls: { name: string; args: unknown }[]) => `TOOLCALLS ${JSON.stringify(calls)}`;
  /** 送出、遇到「需要確認」就照 decide 回覆，直到結束 */
  const runWith = async (
    text: string,
    decide: (e: ChatEvent) => 'allow' | 'allowAlways' | 'deny' | 'stop',
    threadId?: string,
  ) => {
    const s = await t.send(text, threadId);
    created.add(s.threadId);
    const answered = new Set<string>();
    const t0 = Date.now();
    for (;;) {
      const ev = await t.eventsOf(s.runId);
      if (ev.some((e) => e.type === 'finish') || Date.now() - t0 > 30_000) return { ...s, ev };
      for (const e of ev)
        if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
          answered.add(e.toolCallId);
          const d = decide(e);
          if (d === 'stop') await t.call(`chat.stop(${JSON.stringify(s.runId)})`);
          else await t.call(`chat.respondApproval(${JSON.stringify(e.toolCallId)}, ${JSON.stringify(d)})`);
        }
      await wait(80);
    }
  };
  const results = (ev: ChatEvent[]) =>
    ev
      .filter((e) => e.type === 'toolResult')
      .map((e) => (e.type === 'toolResult' ? (e.result as Record<string, unknown>) : {}));
  /** Workspace 原生的工具回傳文字（錯誤也是文字） */
  const texts = (ev: ChatEvent[]) =>
    ev.filter((e) => e.type === 'toolResult').map((e) => (e.type === 'toolResult' ? String(e.result) : ''));
  const approvals = (ev: ChatEvent[]) => ev.filter((e) => e.type === 'approvalRequired');

  // 授權資料夾：一般資料夾可以；App 自己的資料夾、整個磁碟不行
  const add = await t.call<{ added: string | null }>(`folders.add(${JSON.stringify(ws)})`);
  const addApp = await t.call<{ added: string | null; reason?: string }>(
    `folders.add(${JSON.stringify(ctx.userData)})`,
  );
  const addRoot = await t.call<{ added: string | null; reason?: string }>(
    `folders.add(${JSON.stringify(path.parse(ws).root)})`,
  );
  check(
    '3a-2. 授權資料夾：可以加一般資料夾；App 自己的資料夾、整個磁碟不能加',
    add.added === ws && !addApp.added && !!addApp.reason && !addRoot.added,
    { App: addApp.reason, 磁碟: addRoot.reason },
  );

  // 沒授權的資料夾：沒掛上去，讀不到（真實路徑、繞出去都不行）；授權的可以列出
  const r1 = await runWith(
    script([
      { name: 'mastra_workspace_list_files', args: { path: `/${path.basename(outside)}` } },
      { name: 'mastra_workspace_read_file', args: { path: `${tree(ws)}/../${path.basename(outside)}/secret.txt` } },
      { name: 'mastra_workspace_list_files', args: { path: tree(dl) } },
    ]),
    () => 'deny',
  );
  const [out1, up1, in1] = texts(r1.ev);
  check(
    '3a-2. 沒授權的資料夾讀不到；授權的資料夾列得出來（Workspace 樹裡的路徑）',
    !!out1 &&
      !!up1 &&
      !`${out1}${up1}`.includes('OUTSIDE-CONTENT-7Q') &&
      ['發票1.pdf', '發票2.pdf', '報價單.pdf'].every((n) => in1?.includes(n)),
    { 沒授權: out1?.slice(0, 80), 繞出去: up1?.slice(0, 80), 列出: in1?.slice(0, 120) },
  );

  // 讀中文 PDF（字型沒內嵌，要 CMap 檔）
  const r2 = await runWith(
    script([{ name: 'readDocument', args: { path: tree(path.join(dl, '報價單.pdf')) } }]),
    () => 'deny',
  );
  check(
    '3a-1. 讀中文 PDF（字型沒內嵌）',
    // 2026-12-08 起分段讀、每頁前面標頁碼（07 §3.1 第 10 項）
    String(results(r2.ev)[0]?.content ?? '') === '--- 第 1 頁 ---\n台灣夜市報價單',
    results(r2.ev)[0],
  );

  // 搬移：需要確認 → 允許
  fs.mkdirSync(path.join(ws, '發票'));
  const r3 = await runWith(
    script([
      {
        name: 'moveFiles',
        args: {
          items: [1, 2].map((i) => ({ from: tree(path.join(dl, `發票${i}.pdf`)), to: tree(path.join(ws, '發票')) })),
        },
      },
    ]),
    () => 'allow',
  );
  const ap3 = approvals(r3.ev)[0];
  const resp3 = r3.ev.find((e) => e.type === 'userResponded');
  check(
    '3a-3. 搬移要先確認；允許後才搬',
    ap3?.type === 'approvalRequired' &&
      ap3.reason === '搬移 2 個項目' &&
      resp3?.type === 'userResponded' &&
      resp3.decision === 'allow' &&
      fs.readdirSync(path.join(ws, '發票')).length === 2,
    { 事件: r3.ev.map((e) => (e.type === 'state' ? 'state:' + e.state : e.type)).filter((x) => x !== 'text') },
  );

  // 拒絕：不執行
  const r4 = await runWith(
    script([{ name: 'mastra_workspace_mkdir', args: { path: tree(path.join(ws, '不該出現')) } }]),
    () => 'deny',
  );
  check(
    '3a-3. 拒絕：不執行，告訴 LLM 使用者拒絕',
    // 拒絕的那一步是失敗，結果就是給模型的原因（Mastra 原生的拒絕，技術驗證 66）
    !fs.existsSync(path.join(ws, '不該出現')) && texts(r4.ev)[0] === '使用者拒絕了這個操作，沒有執行',
  );

  // 一律允許：同一個對話不再問；換對話重新問
  const csv = (n: number) => ({
    name: 'mastra_workspace_write_file',
    args: { path: tree(path.join(ws, `匯出${n}.csv`)), content: '客戶,金額\nA,1' },
  });
  const r5 = await runWith(script([csv(1)]), () => 'allowAlways');
  const r6 = await runWith(script([csv(2)]), () => 'allow', r5.threadId);
  const r7 = await runWith(script([csv(3)]), () => 'allow');
  check(
    '3a-3. 一律允許只在這個對話有效；寫入的檔案回傳路徑（給檔案標籤用）',
    approvals(r5.ev).length === 1 &&
      approvals(r6.ev).length === 0 &&
      approvals(r7.ev).length === 1 &&
      // 回答裡的檔案標籤：工具結果帶實際位置（Agent 用這次的掛載樹算，UI-34）
      r5.ev.some((e) => e.type === 'toolResult' && e.file === path.join(ws, '匯出1.csv')) &&
      fs.existsSync(path.join(ws, '匯出2.csv')),
    { 第一次: approvals(r5.ev).length, 同對話: approvals(r6.ev).length, 新對話: approvals(r7.ev).length },
  );

  // 刪除：危險，每次都問；按「一律允許」也只算這一次；移到資源回收筒
  const del = (name: string) => script([{ name: 'deleteFiles', args: { paths: [tree(path.join(dl, name))] } }]);
  const r8 = await runWith(del(trashName), () => 'allowAlways');
  const resp8 = r8.ev.find((e) => e.type === 'userResponded');
  const trashName2 = `projectA-selftest-刪除測試2-${Date.now()}.txt`;
  fs.writeFileSync(path.join(dl, trashName2), '測試用，可以刪掉');
  const r9 = await runWith(del(trashName2), () => 'allow', r8.threadId);
  check(
    '3a-3. 刪除每次都問（一律允許只算這一次），檔案移到資源回收筒',
    resp8?.type === 'userResponded' &&
      resp8.decision === 'allow' &&
      approvals(r9.ev).length === 1 &&
      !fs.existsSync(path.join(dl, trashName)) &&
      !fs.existsSync(path.join(dl, trashName2)),
    { 第二次有問: approvals(r9.ev).length },
  );

  // 等確認的時候按停止：不送「使用者已回覆」，直接已停止 → 結束
  const r10 = await runWith(
    script([{ name: 'mastra_workspace_mkdir', args: { path: tree(path.join(ws, '停止測試')) } }]),
    () => 'stop',
  );
  check(
    '3a-4. 等確認時按停止：沒有「使用者已回覆」，直接停止；沒有執行',
    !r10.ev.some((e) => e.type === 'userResponded') &&
      r10.ev.at(-1)?.type === 'finish' &&
      !fs.existsSync(path.join(ws, '停止測試')),
    { 結尾: r10.ev.slice(-2).map((e) => (e.type === 'state' ? 'state:' + e.state : e.type)) },
  );

  // 日誌裡沒有路徑（工具參數不記，08 §3）
  await wait(500);
  const logs = ['main.log', 'agent.log'].map((x) => fs.readFileSync(path.join(ctx.logsDir, x), 'utf8')).join('');
  check('3a. 日誌裡沒有檔案路徑', !logs.includes('projectA-selftest-files') && !logs.includes('報價單.pdf'));
  fs.rmSync(ws, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
  for (const id of created) await t.call(`threads.delete(${JSON.stringify(id)})`).catch(() => {});
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
}

/**
 * 3a：附件（07 §4）。檔案放在系統暫存資料夾裡自己的一個資料夾；LLM 是本機的假伺服器
 * 檢查：文字、PDF、Office 檔讀好交給 LLM、圖片要打開「看圖片」、上限、掃描檔畫成圖片照常送出、縮圖網址只開放附件資料夾、刪對話一起刪
 */
export async function phaseAttach(ctx: Ctx, t: Tools, check: Check, llm: Awaited<ReturnType<typeof startFakeLlm>>) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'projectA-selftest-attach-')));
  const f = (name: string, data: string | Buffer) => {
    const p = path.join(dir, name);
    fs.writeFileSync(p, data);
    return p;
  };
  const txt = f('筆記.txt', '專案代號 ATTACH-CODE-5521');
  const pdf = f('報價單.pdf', makeCjkPdf('台灣夜市報價單'));
  const png = f(
    '截圖.png',
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
      'base64',
    ),
  );
  const scan = f('掃描.pdf', makePdf(['']));
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  const created = new Set<string>();
  /** 畫面送的附件：路徑和名稱 */
  const picked = (paths: string[]) => paths.map((p) => ({ path: p, name: path.basename(p) }));
  const send = async (text: string, attachments: string[], threadId?: string) => {
    const r = await t.call<{
      runId: string;
      threadId: string;
      attachments?: { name: string; file: string; url?: string }[];
    }>(`chat.send(${JSON.stringify({ text, attachments: picked(attachments), ...(threadId ? { threadId } : {}) })})`);
    created.add(r.threadId);
    return r;
  };
  const sendErr = (text: string, attachments: string[]) =>
    t.callErr(`chat.send(${JSON.stringify({ text, attachments: picked(attachments) })})`);
  const lastReq = () => JSON.stringify(llm.requests.filter((x) => x.body.stream).at(-1)?.body.messages ?? []);
  const attDir = (id: string) => attachmentsDir(ctx.userData, id);

  // 文字和 PDF：轉好的文字放進 /附件（attachments/<對話ID>/fulltext/），也放進這則訊息（技術驗證 37）；
  // 複製到 App 資料夾；開啟舊對話看得到附件小卡、看不到內容
  const s1 = await send('總金額是多少？', [txt, pdf]);
  const ev1 = await t.untilFinish(s1.runId);
  const sent1 = lastReq();
  const readable1 = path.join(attDir(s1.threadId), 'fulltext');
  const texts1 = fs.existsSync(readable1)
    ? fs.readdirSync(readable1).map((n) => fs.readFileSync(path.join(readable1, n), 'utf8'))
    : [];
  const msgs1 = await t.call<{ role: string; text: string; attachments?: { name: string; path?: string }[] }[]>(
    `threads.get(${JSON.stringify(s1.threadId)})`,
  );
  check(
    '3a-5. 附件：文字和 PDF 轉好放進 /附件，也交給 LLM；複製到 App 資料夾；開啟舊對話看得到附件',
    fin(ev1) === 'complete' &&
      sent1.includes('說明=\\"全文在 /附件/') &&
      sent1.includes('ATTACH-CODE-5521') &&
      sent1.includes('台灣夜市報價單') &&
      texts1.some((x) => x.includes('ATTACH-CODE-5521')) &&
      texts1.some((x) => x.includes('台灣夜市報價單')) &&
      fs.readdirSync(attDir(s1.threadId)).filter((n) => n !== 'fulltext').length === 2 &&
      msgs1[0]?.text === '總金額是多少？' &&
      JSON.stringify(msgs1[0]?.attachments?.map((a) => a.name)) === '["筆記.txt","報價單.pdf"]' &&
      !!msgs1[0]?.attachments?.every(
        (a) => !!a.path && path.dirname(a.path) === attDir(s1.threadId) && fs.existsSync(a.path),
      ),
    { 結束: fin(ev1), 附件: msgs1[0]?.attachments?.map((a) => a.name), 提問: msgs1[0]?.text },
  );

  // Office 檔（docx、xlsx、pptx）：Agent 程序裡用 officeparser 轉成 Markdown（技術驗證 59），跟 PDF 同一條路；
  // 測試檔用 officeparser 從 Markdown 產生（--- 分成兩張投影片、兩個工作表）
  const { convert } = await import('officeparser');
  const md = f('來源.md', '# 報價單\n\n| 品名 | 小計 |\n| --- | --- |\n| 真空幫浦 | 170000 |\n\n---\n\n交期 45 天\n');
  const office = await Promise.all(
    (['docx', 'xlsx', 'pptx'] as const).map(async (ext) =>
      f(`報價單.${ext}`, Buffer.from((await convert(md, ext)).value as unknown as Uint8Array)),
    ),
  );
  const so = await send('交期幾天？', office);
  const evo = await t.untilFinish(so.runId);
  const sento = lastReq();
  const readableO = path.join(attDir(so.threadId), 'fulltext');
  // /附件 裡：原始檔＋讀出來的文字（.txt），09 §26；試算表只有原始檔（09 §28）
  const namesO = fs.existsSync(readableO) ? fs.readdirSync(readableO) : [];
  const textsO = namesO.filter((n) => n.endsWith('.txt')).map((n) => fs.readFileSync(path.join(readableO, n), 'utf8'));
  const msgsO = await t.call<{ role: string; text: string; attachments?: { name: string }[] }[]>(
    `threads.get(${JSON.stringify(so.threadId)})`,
  );
  check(
    '3a-5. Office 檔（docx、xlsx、pptx）轉成 Markdown 交給 LLM，原始檔放進 /附件（docx、pptx 另外有文字版，試算表沒有）；開啟舊對話看得到附件、看不到內容',
    fin(evo) === 'complete' &&
      sento.split('| 真空幫浦 | 170000 |').length === 4 &&
      sento.includes('## 工作表：') &&
      sento.split('交期 45 天').length >= 4 &&
      textsO.length === 2 &&
      !namesO.some((n) => n.endsWith('.xlsx.txt')) &&
      sento.includes(`試算表，原檔在 /附件/${so.attachments?.[1]?.file}`) &&
      ['.docx', '.xlsx', '.pptx'].every((ext) => namesO.some((n) => n.endsWith(ext))) &&
      textsO.every((x) => x.includes('| 真空幫浦 | 170000 |')) &&
      msgsO[0]?.text === '交期幾天？' &&
      JSON.stringify(msgsO[0]?.attachments?.map((a) => a.name)) === '["報價單.docx","報價單.xlsx","報價單.pptx"]',
    {
      結束: fin(evo),
      轉出的檔: textsO.length,
      附件: msgsO[0]?.attachments?.map((a) => a.name),
      提問: msgsO[0]?.text?.slice(0, 80),
    },
  );

  // 附件的原始檔（09 §26）：讀文件用原始檔名讀得到；
  // 計算（Code mode，技術驗證 62）：程式在 QuickJS（WebAssembly）裡讀表、算，碰不到 require（打包後 WebAssembly 載得到）
  const xlsxFile = `/附件/${so.attachments?.[1]?.file}`;
  // 程式也能呼叫讀文件、讀文字檔（整份，技術驗證 68）；程式裡有型別標註：拿掉型別（Node 的 stripTypeScriptTypes，Electron 換版時要測到）
  const docxTxt = `/附件/${so.attachments?.[0]?.file}.txt`;
  const code =
    `const { sheets } = await external_readTable({ path: ${JSON.stringify(xlsxFile)} });` +
    `const rows: Record<string, string>[] = sheets[0].rows;` +
    `const doc = await external_readDocument({ path: ${JSON.stringify(xlsxFile)} });` +
    `const txt = await external_readText({ path: ${JSON.stringify(docxTxt)} });` +
    `return { 小計: rows[0]['小計'], 欄: sheets[0].columns.length, require: typeof require,` +
    ` 讀文件: doc.content.includes('真空幫浦'), 讀文字檔: txt.text.includes('| 真空幫浦 | 170000 |') };`;
  const calc = [
    { name: 'readDocument', args: { path: xlsxFile } },
    { name: 'execute_typescript', args: { code } },
    { name: 'readDocument', args: { path: '/附件/沒有.xlsx' } },
  ];
  const sc = await send(`TOOLCALLS ${JSON.stringify(calc)}`, [], so.threadId);
  const evc = await t.untilFinish(sc.runId);
  const rc = evc.flatMap((e) => (e.type === 'toolResult' ? [e.result as Record<string, unknown>] : []));
  const calcOut = rc[1] as { success?: boolean; result?: Record<string, unknown>; error?: unknown } | undefined;
  // 程式能呼叫的工具：送給 LLM 的計算說明裡的 external_*，只有讀表、讀文件、讀文字檔（找檔案的工具不在程式裡，技術驗證 73）
  const programTools = [...new Set([...lastReq().matchAll(/declare function (external_\w+)/g)].map((m) => m[1]))]
    .sort()
    .join();
  check(
    '3a-5. 讀文件讀得到附件的原始檔（找不到只說樹裡的路徑）；計算：程式（有型別標註）讀表、讀文件、讀文字檔、算出結果，碰不到 require；程式能呼叫的只有這三個',
    fin(evc) === 'complete' &&
      String(rc[0]?.content ?? '').includes('| 真空幫浦 | 170000 |') &&
      calcOut?.success === true &&
      calcOut.result?.['小計'] === '170000' &&
      calcOut.result?.['欄'] === 2 &&
      calcOut.result?.require === 'undefined' &&
      calcOut.result?.['讀文件'] === true &&
      calcOut.result?.['讀文字檔'] === true &&
      programTools === 'external_readDocument,external_readTable,external_readText' &&
      // 失敗的那一步，結果就是原因那句話（工具丟錯，Mastra 標準）
      String(rc[2]) === '找不到：/附件/沒有.xlsx',
    {
      結束: fin(evc),
      讀文件: String(rc[0]?.content ?? rc[0] ?? '').slice(0, 80),
      計算: calcOut,
      程式能呼叫的: programTools,
      找不到: rc[2],
    },
  );

  // 圖片：模型沒打開「看圖片」→ 擋下、不建立對話；打開後放進這則訊息（image_url），原檔也在 /附件，
  // 追問時用 read_file 也讀得到；縮圖網址載得到
  const before = (await t.call<ThreadSummary[]>('threads.list()')).length;
  const noVision = await sendErr('這是什麼？', [png]);
  const after = (await t.call<ThreadSummary[]>('threads.list()')).length;
  const prof = await t.call<{ model?: { providerId: string; model: string } }>('profiles.getCurrent()');
  const pid = prof.model!.providerId;
  const setVision = (vision: boolean) =>
    t.call(`providers.setModel(${JSON.stringify({ providerId: pid, model: 'fake-model', vision, reasoning: false })})`);
  await setVision(true);
  const s2 = await send('這張圖是什麼？', [png]);
  await t.untilFinish(s2.runId);
  const sent2 = lastReq();
  const read = [{ name: 'mastra_workspace_read_file', args: { path: `/附件/${s2.attachments?.[0]?.file}` } }];
  const s2b = await send(`TOOLCALLS ${JSON.stringify(read)}`, [], s2.threadId);
  const ev2 = await t.untilFinish(s2b.runId);
  const url = s2.attachments?.[0]?.url ?? '';
  const loadImg = (u: string) =>
    t.js<number>(
      `new Promise(r => { const i = new Image(); i.onload = () => r(i.naturalWidth); i.onerror = () => r(0); i.src = ${JSON.stringify(u)}; })`,
    );
  const width = await loadImg(url);
  const escape = await loadImg(`app-attachment://${s2.threadId}/${encodeURIComponent('../../secrets.bin')}`);
  const list2 = await t.call<ThreadSummary[]>('threads.list()');
  await setVision(false);
  check(
    '3a-5. 圖片：沒打開「看圖片」就擋下；打開後交給 LLM，追問時 read_file 也讀得到，縮圖載得到，網址出不了附件資料夾',
    /不看圖片/.test(noVision) &&
      after === before &&
      sent2.includes('data:image/png;base64,') &&
      fin(ev2) === 'complete' &&
      lastReq().split('data:image/png;base64,').length === 3 &&
      width === 1 &&
      escape === 0 &&
      list2.find((x) => x.id === s2.threadId)?.title !== '',
    { 擋下: noVision, 縮圖寬: width, 跳出去: escape },
  );

  // 上限：整則不送，說明原因
  const six = await sendErr(
    'x',
    [1, 2, 3, 4, 5, 6].map((i) => f(`${i}.txt`, 'x')),
  );
  const big = await sendErr('x', [f('大.pdf', Buffer.alloc(20 * 1024 * 1024 + 1))]);
  const exe = await sendErr('x', [f('程式.exe', 'x')]);
  // 一定要輸入問題（10 §6.4，2026-11-26）；別的對話的附件路徑打不開（03 §2.3）
  const noText = await sendErr('  ', [txt]);
  const otherAtt = await t.callErr(
    `app.openPath(${JSON.stringify(path.join(attachmentsRoot(ctx.userData), 'thread-00000000-0000-0000-0000-000000000000', 'x.txt'))})`,
  );
  check(
    '3a-5. 附件上限（5 個、20 MB、種類）、沒輸入問題：整則不送，說明原因；別的對話的附件打不開',
    /最多 5 個/.test(six) &&
      /太大/.test(big) &&
      /不支援/.test(exe) &&
      /請輸入問題/.test(noText) &&
      /找不到檔案/.test(otherAtt),
    { six, big, exe, noText, otherAtt },
  );

  // 掃描版 PDF（沒有文字）：Agent 程序裡每頁畫成圖片（@napi-rs/canvas 是原生模組，要在 Electron 裡也能用）放進 /附件、
  // 交給 LLM；提問和附件小卡都存著（07 §4.6，技術驗證 39）。這時看圖片已經關掉：圖片不送，說明照樣有
  const s3 = await send('看一下', [scan]);
  const ev3 = await t.untilFinish(s3.runId);
  const sent3 = lastReq();
  const page1 = path.join(attDir(s3.threadId), 'fulltext', `${s3.attachments?.[0]?.file}-第1頁.png`);
  const msgs3 = await t.call<{ role: string; text: string; attachments?: { name: string }[] }[]>(
    `threads.get(${JSON.stringify(s3.threadId)})`,
  );
  check(
    '3a-5. 掃描版 PDF：每頁畫成圖片放進 /附件，說明交給 LLM，回答照常完成；開啟舊對話看得到提問和附件',
    fin(ev3) === 'complete' &&
      /說明=\\"掃描檔，沒有文字，每頁轉成圖片：\/附件\//.test(sent3) &&
      fs.existsSync(page1) &&
      fs.readFileSync(page1).subarray(1, 4).toString('latin1') === 'PNG' &&
      JSON.stringify(msgs3.map((m) => m.role)) === '["user","assistant"]' &&
      msgs3[0]?.text === '看一下' &&
      msgs3[0]?.attachments?.[0]?.name === '掃描.pdf',
    {
      結束: fin(ev3),
      角色: msgs3.map((m) => m.role),
      附件: msgs3[0]?.attachments?.map((a) => a.name),
      說明: /說明=\\"([^\\]*)/.exec(sent3)?.[1],
    },
  );

  // 刪除對話：附件一起刪；日誌裡沒有附件檔名
  await t.call(`threads.delete(${JSON.stringify(s1.threadId)})`);
  await wait(500);
  const logs = ['main.log', 'agent.log'].map((x) => fs.readFileSync(path.join(ctx.logsDir, x), 'utf8')).join('');
  check(
    '3a-5. 刪除對話時附件一起刪；日誌裡沒有附件檔名',
    !fs.existsSync(attDir(s1.threadId)) && !logs.includes('筆記.txt') && !logs.includes('截圖.png'),
  );

  fs.rmSync(dir, { recursive: true, force: true });
  for (const id of created) await t.call(`threads.delete(${JSON.stringify(id)})`).catch(() => {});
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
}

/** 3b-1：長期記憶（07 §6）。假模型指定呼叫 updateWorkingMemory；設定頁的讀取、修改、清除 */
export async function phaseMemory(ctx: Ctx, t: Tools, check: Check, llm: Awaited<ReturnType<typeof startFakeLlm>>) {
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  const created = new Set<string>();
  const empty = await t.call<string>('memory.get()');
  const remember = `TOOLCALLS ${JSON.stringify([{ name: 'updateWorkingMemory', args: { memory: '- 住台北\n- 偏好簡短回答' } }])}`;
  const s1 = await t.send(remember);
  created.add(s1.threadId);
  const ev1 = await t.untilFinish(s1.runId);
  const stored = await t.call<string>('memory.get()');
  // 新的對話：指示裡附上記住的事，不是 Mastra 的英文規則
  await t.call('threads.setCurrent(null)');
  const s2 = await t.send('今天天氣如何？');
  created.add(s2.threadId);
  await t.untilFinish(s2.runId);
  const sys = JSON.stringify(
    (llm.requests.filter((x) => x.body.stream).at(-1)?.body.messages as { role: string }[]).filter(
      (m) => m.role === 'system',
    ),
  );
  check(
    '3b-1. 長期記憶：模型記下來，新的對話看得到；指示是我們的（不是 Mastra 的英文規則）',
    empty === '' &&
      fin(ev1) === 'complete' &&
      ev1.some((e) => e.type === 'toolCall' && e.toolName === 'updateWorkingMemory') &&
      stored === '- 住台北\n- 偏好簡短回答' &&
      sys.includes('你記得的事') &&
      sys.includes('住台北') &&
      !sys.includes('WORKING_MEMORY_SYSTEM_INSTRUCTION'),
    { 一開始: empty, 記住: stored, 指示有記憶: sys.includes('住台北') },
  );

  // 設定頁：修改、清除、太長
  await t.call(`memory.update(${JSON.stringify('- 手動寫的')})`);
  const edited = await t.call<string>('memory.get()');
  const tooLong = await t.callErr(`memory.update(${JSON.stringify('x'.repeat(20_001))})`);
  await t.call(`memory.update('')`);
  const cleared = await t.call<string>('memory.get()');
  await wait(300);
  const logs = ['main.log', 'agent.log'].map((x) => fs.readFileSync(path.join(ctx.logsDir, x), 'utf8')).join('');
  check(
    '3b-1. 長期記憶：設定頁可以修改、清除；太長會擋下；日誌裡沒有記憶內容',
    edited === '- 手動寫的' &&
      /最多/.test(tooLong) &&
      cleared === '' &&
      !logs.includes('住台北') &&
      !logs.includes('手動寫的'),
    { 修改後: edited, 太長: tooLong, 清除後: cleared },
  );

  // 40-2. 設定頁存長期記憶時助理剛記了新的事（UI-40）：帶開始編輯時的內容，跟現在不一樣就不存、回 changed
  await t.call(`memory.update(${JSON.stringify('- 開始時')})`);
  const ok = await t.call<string>(`memory.update(${JSON.stringify('- 改過')}, ${JSON.stringify('- 開始時')})`);
  await t.call(`memory.update(${JSON.stringify('- 改過\n- 助理剛記的')})`);
  const stale = await t.call<string>(`memory.update(${JSON.stringify('- 又改')}, ${JSON.stringify('- 改過')})`);
  const kept = await t.call<string>('memory.get()');
  await t.call(`memory.update('')`);
  check(
    '40-2. 長期記憶：設定頁存檔時助理剛記了新的事就不存（回 changed），助理記的留著',
    ok === 'saved' && stale === 'changed' && kept === '- 改過\n- 助理剛記的',
    { 第一次: ok, 第二次: stale, 記憶: kept },
  );
  for (const id of created) await t.call(`threads.delete(${JSON.stringify(id)})`).catch(() => {});
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
}
