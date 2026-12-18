// 自動測試：MCP（3b）、登入、加權限
import fs from 'node:fs';
import path from 'node:path';
import { ATTACHMENT_MAX_IMAGE_BYTES, type ChatEvent, type ThreadMessage } from '@projecta/shared';
import { attachmentsDir, startFakeLlm } from '@projecta/shared/node';
import { type Ctx, wait, type Check, type Tools } from './common.js';

/**
 * 3b-2：MCP（07 §7）。用 App 自己的執行檔跑測試用 MCP 伺服器（out/main/fake-mcp.js，ELECTRON_RUN_AS_NODE）；
 * 新增、連線狀態、機密不外洩、工具權限（詢問／允許／拒絕）、個人檔案的開關、連不上、重新連線、刪除
 */
export async function phaseMcp(ctx: Ctx, t: Tools, check: Check, llm: Awaited<ReturnType<typeof startFakeLlm>>) {
  const SECRET = 'SELFTEST-MCP-SECRET-55';
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  const created = new Set<string>();
  const statusOf = (id: string) =>
    t.js<{ state: string; toolCount?: number; error?: string } | undefined>(
      `window.__mcp.filter(s => s.serverId === ${JSON.stringify(id)}).at(-1)`,
    );
  const untilState = async (id: string, states: string[], ms = 30_000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const s = await statusOf(id);
      if (s && states.includes(s.state)) return s;
      await wait(100);
    }
    return statusOf(id);
  };
  const lastTools = () =>
    (
      (llm.requests.filter((x) => x.body.stream).at(-1)?.body.tools as { function: { name: string } }[] | undefined) ??
      []
    ).map((x) => x.function.name);
  const script = (calls: { name: string; args: unknown }[]) => `TOOLCALLS ${JSON.stringify(calls)}`;
  const runWith = async (text: string, decide: 'allow' | 'deny') => {
    await t.call('threads.setCurrent(null)');
    const s = await t.send(text);
    created.add(s.threadId);
    const answered = new Set<string>();
    const t0 = Date.now();
    for (;;) {
      const ev = await t.eventsOf(s.runId);
      if (ev.some((e) => e.type === 'finish') || Date.now() - t0 > 30_000) return ev;
      for (const e of ev)
        if (e.type === 'approvalRequired' && !answered.has(e.toolCallId)) {
          answered.add(e.toolCallId);
          await t.call(`chat.respondApproval(${JSON.stringify(e.toolCallId)}, ${JSON.stringify(decide)})`);
        }
      await wait(80);
    }
  };

  // 新增：自動在目前的個人檔案啟用並連線
  const id = await t.call<string>(
    `mcp.save(${JSON.stringify({
      name: 'Fake',
      type: 'local',
      command: process.execPath,
      args: [path.join(import.meta.dirname, 'fake-mcp.js')],
      secrets: { ELECTRON_RUN_AS_NODE: '1', FAKE_TOKEN: SECRET },
    })})`,
  );
  const st = await untilState(id, ['connected', 'error']);
  const list =
    await t.call<{ id: string; enabled: boolean; secretNames: string[]; status: { state: string } }[]>('mcp.list()');
  const tools = await t.call<{ name: string; permission: string }[]>(`mcp.listTools(${JSON.stringify(id)})`);
  check(
    '3b-2. MCP：新增後自動啟用、連線、3 個工具（預設詢問）；清單和 mcp.json 沒有機密（貼上 JSON 的解析由 shared 的單元測試涵蓋）',
    st?.state === 'connected' &&
      st.toolCount === 3 &&
      list[0]?.enabled === true &&
      !JSON.stringify(list).includes(SECRET) &&
      !fs.readFileSync(path.join(ctx.userData, 'mcp.json'), 'utf8').includes(SECRET) &&
      JSON.stringify(tools.map((x) => [x.name, x.permission])) === '[["echo","ask"],["add","ask"],["slow","ask"]]',
    { 狀態: st, 工具: tools.map((x) => x.name) },
  );

  // 詢問：跳確認卡，允許後執行；允許：不問
  const ev1 = await runWith(script([{ name: 'fake_echo', args: { text: '你好' } }]), 'allow');
  const toolsSent = lastTools();
  await t.call(`mcp.setToolPermission(${JSON.stringify(id)}, 'add', 'allow')`);
  const ev2 = await runWith(script([{ name: 'fake_add', args: { a: 2, b: 3 } }]), 'deny');
  const res = (ev: ChatEvent[]) =>
    JSON.stringify(ev.filter((e) => e.type === 'toolResult').map((e) => (e.type === 'toolResult' ? e.result : null)));
  check(
    '3b-2. MCP 工具：交給模型（伺服器前綴）；「詢問」先跳確認卡、允許後執行；「允許」不問',
    toolsSent.includes('fake_echo') &&
      toolsSent.includes('fake_add') &&
      ev1.some((e) => e.type === 'approvalRequired') &&
      res(ev1).includes('echo: 你好') &&
      !ev2.some((e) => e.type === 'approvalRequired') &&
      res(ev2).includes('5'),
    {
      給模型的工具: toolsSent.filter((n) => n.startsWith('fake')),
      結果1: res(ev1).slice(0, 80),
      結果2: res(ev2).slice(0, 80),
    },
  );

  // 拒絕：模型看不到；關掉這個個人檔案的開關：工具都不給、狀態「關」
  await t.call(`mcp.setToolPermission(${JSON.stringify(id)}, 'echo', 'deny')`);
  await runWith('你好', 'deny');
  const afterDeny = lastTools();
  await t.call(`mcp.setEnabled(${JSON.stringify(id)}, false)`);
  const off = await untilState(id, ['off']);
  await runWith('你好', 'deny');
  const afterOff = lastTools();
  check(
    '3b-2. MCP：「拒絕」的工具模型看不到；關掉開關後工具都不給、狀態「關」',
    !afterDeny.includes('fake_echo') &&
      afterDeny.includes('fake_add') &&
      !afterOff.some((n) => n.startsWith('fake')) &&
      off?.state === 'off',
    { 拒絕後: afterDeny.filter((n) => n.startsWith('fake')), 關掉後: afterOff.filter((n) => n.startsWith('fake')) },
  );

  // 3b-3. Skill 需要的 MCP 伺服器（07 §5.9 ⑤）：這個個人檔案沒開那個伺服器時，清單標出缺的、助理拿不到這個 Skill、
  //       打 / 指定的不送出（錯誤寫缺哪些）；打開後都正常
  const sysOf = () => JSON.stringify(llm.requests.filter((x) => x.body.stream).at(-1)?.body.messages ?? []);
  const needSkill = await t.call<string>(
    `skills.save(${JSON.stringify({
      name: '用 Fake 查',
      description: '要用 Fake 查東西時使用',
      instructions: '用 Fake 的 echo 工具查。',
      references: [],
      mcp: [{ id, name: 'Fake' }],
    })})`,
  );
  const missOf = async () =>
    (await t.call<{ id: string; missingMcp: { name: string; why: string }[] }[]>('skills.list()'))
      .find((x) => x.id === needSkill)
      ?.missingMcp.map((m) => `${m.name}:${m.why}`);
  const missOff = await missOf();
  await runWith('你好', 'deny');
  const sysOff = sysOf();
  const pickedErr = await t.callErr(`chat.send(${JSON.stringify({ text: '查一下', skill: needSkill })})`);
  await t.call(`mcp.setEnabled(${JSON.stringify(id)}, true)`);
  await untilState(id, ['connected']);
  const missOn = await missOf();
  await runWith('你好', 'deny');
  const sysOn = sysOf();
  await t.call(`skills.delete(${JSON.stringify(needSkill)})`);
  check(
    '3b-3. Skill 需要的 MCP 伺服器：沒開時清單標出缺的、助理拿不到、打 / 指定的不送出；打開後都正常',
    missOff?.join() === 'Fake:off' &&
      !sysOff.includes(needSkill) &&
      /用不了：Fake（這個個人檔案沒開啟）/.test(pickedErr) &&
      missOn?.length === 0 &&
      sysOn.includes(needSkill),
    {
      沒開時缺: missOff,
      沒開時助理看得到: sysOff.includes(needSkill),
      打斜線: pickedErr,
      打開後缺: missOn,
      打開後看得到: sysOn.includes(needSkill),
    },
  );

  // 重新打開、重新連線；連不上的伺服器；刪除
  await t.call(`mcp.setEnabled(${JSON.stringify(id)}, true)`);
  await untilState(id, ['connected']);
  await t.js('window.__mcp.length = 0, true');
  await t.call(`mcp.reconnect(${JSON.stringify(id)})`);
  const re = await untilState(id, ['connected', 'error']);
  const sawConnecting = await t.js<boolean>(`window.__mcp.some(s => s.state === 'connecting')`);
  const badId = await t.call<string>(
    `mcp.save(${JSON.stringify({ name: '壞掉的', type: 'local', command: 'projecta-no-such-command', secrets: { TOKEN: SECRET } })})`,
  );
  const bad = await untilState(badId, ['error', 'connected']);
  await t.call(`mcp.delete(${JSON.stringify(id)})`);
  await t.call(`mcp.delete(${JSON.stringify(badId)})`);
  const afterDelete = await t.call<unknown[]>('mcp.list()');
  await wait(300);
  const logs = ['main.log', 'agent.log'].map((x) => fs.readFileSync(path.join(ctx.logsDir, x), 'utf8')).join('');
  check(
    '3b-2. MCP：重新連線；連不上時狀態「錯誤」、原因看得懂且沒有機密；刪除；日誌沒有機密',
    sawConnecting &&
      re?.state === 'connected' &&
      bad?.state === 'error' &&
      !!bad.error &&
      !bad.error.includes(SECRET) &&
      afterDelete.length === 0 &&
      !logs.includes(SECRET),
    { 重新連線: re?.state, 錯誤: bad?.error },
  );

  // 3b-4. MCP 工具產生的圖片（UI-20）：重讀對話時存進附件資料夾，畫面拿網址（不送圖片本身），回答最後面顯示得出來
  const picId = await t.call<string>(
    `mcp.save(${JSON.stringify({
      name: 'Pic',
      type: 'local',
      command: process.execPath,
      args: [path.join(import.meta.dirname, 'fake-mcp.js')],
      secrets: { ELECTRON_RUN_AS_NODE: '1', FAKE_SNAPSHOT: '1' },
    })})`,
  );
  await untilState(picId, ['connected', 'error']);
  const picEv = await runWith(script([{ name: 'pic_snapshot', args: {} }]), 'allow');
  const picThread = picEv[0]?.threadId ?? '';
  const picMsgs = await t.call<ThreadMessage[]>(`threads.get(${JSON.stringify(picThread)})`);
  const picStep = picMsgs.flatMap((m) => m.parts ?? []).find((p) => p.type === 'tool');
  const pic = picStep?.type === 'tool' ? picStep.images?.[0] : undefined;
  // 打開這個對話（像使用者點側欄），再看回答最後面
  await t.call(`threads.setCurrent(${JSON.stringify(picThread)})`);
  // 畫面上的圖片真的載入了：等它載完看實際寬度（頁面的 CSP 不讓程式 fetch app-attachment:，跟附件縮圖的檢查一樣用圖片本身）
  const shown = await t.js<{ src: string; width: number } | null>(
    `new Promise(r => { let n = 0; const f = () => { const img = document.querySelector('.ans .pics img'); if (!img) return ++n > 50 ? r(null) : setTimeout(f, 100); const done = () => r({ src: img.src, width: img.naturalWidth }); if (img.complete) done(); else { img.onload = done; img.onerror = done; } }; f(); })`,
  );
  check(
    '3b-4. MCP 工具的圖片：存進附件資料夾、畫面拿網址不拿圖片本身；回答最後面顯示得出來',
    !!pic?.path &&
      fs.existsSync(pic.path) &&
      path.dirname(pic.path) === attachmentsDir(ctx.userData, picThread) &&
      !JSON.stringify(picMsgs).includes('AAAAAAAAAA') &&
      shown?.src === pic.url &&
      // PNG 檔頭第 16～19 位元組是寬度
      shown?.width === fs.readFileSync(pic.path).readUInt32BE(16),
    {
      畫面: shown,
      頁面: await t.js<unknown>(`(() => ({
        設定頁: !!document.querySelector('.settings'),
        回答數: document.querySelectorAll('.ans').length,
        提問數: document.querySelectorAll('.u').length,
      }))()`),
      目前的對話: await t.call<string | null>('threads.getCurrent()'),
      這段對話: picThread,
      訊息: picMsgs.map((m) => `${m.role}:${(m.parts ?? []).map((p) => p.type).join('+')}`),
      檔案在: !!pic?.path && fs.existsSync(pic.path),
      圖片: pic?.file,
    },
  );

  // 3b-5. 超過 5 MB 的圖先縮小再給模型看（技術驗證 80）：Agent 請 Main 用 nativeImage 縮，工具之後那一步送的是縮過的圖
  const [prov] = await t.call<{ id: string }[]>('providers.list()');
  const setVision = (vision: boolean) =>
    t.call(
      `providers.setModel(${JSON.stringify({ providerId: prov?.id, model: 'fake-model', vision, reasoning: false })})`,
    );
  await setVision(true);
  await runWith(script([{ name: 'pic_bigshot', args: {} }]), 'allow');
  const bigMsgs = JSON.stringify(llm.requests.filter((x) => x.body.stream).at(-1)?.body.messages ?? []);
  await setVision(false);
  await t.call(`mcp.delete(${JSON.stringify(picId)})`);
  const sentImg = /data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)/.exec(bigMsgs);
  const sentBytes = sentImg ? Buffer.from(sentImg[2]!, 'base64') : null;
  check(
    '3b-5. MCP 工具超過 5 MB 的圖：Main 縮小後送給模型（不是「太大沒有送出」）',
    !!sentBytes &&
      sentBytes.length > 0 &&
      sentBytes.length <= ATTACHMENT_MAX_IMAGE_BYTES &&
      // PNG 或 JPEG 的檔頭
      ['89504e47', 'ffd8ffe0', 'ffd8ffdb', 'ffd8ffe1'].includes(sentBytes.subarray(0, 4).toString('hex')) &&
      !bigMsgs.includes('太大'),
    { 格式: sentImg?.[1], 大小: sentBytes?.length, 說太大: bigMsgs.includes('太大') },
  );
  for (const tid of created) await t.call(`threads.delete(${JSON.stringify(tid)})`).catch(() => {});
  await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`);
}

/**
 * MCP 伺服器的登入（OAuth，09 §13）：本機假的 OAuth＋MCP 伺服器；Main 在自動測試時用程式代替瀏覽器（不開真的瀏覽器）。
 * 整條路：畫面 → Main → Agent（utilityProcess）→ 登入（Mastra 的 provider＋等瀏覽器回來的伺服器＋MCP SDK 的 auth()）→ Main 加密保存登入資料 → 對話用工具 → 登出
 */
export async function phaseMcpOAuth(ctx: Ctx, t: Tools, check: Check, llm: Awaited<ReturnType<typeof startFakeLlm>>) {
  const { startFakeOAuthMcp } = await import('../../../../../packages/core/src/testing/fake-oauth-mcp.js');
  const fake = await startFakeOAuthMcp({ clientId: 'selftest-client' });
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  try {
    const statusOf = (id: string) =>
      t.js<{ state: string; loggingIn?: boolean; account?: string; error?: string } | undefined>(
        `window.__mcp.filter(s => s.serverId === ${JSON.stringify(id)}).at(-1)`,
      );
    const untilState = async (id: string, states: string[], ms = 30_000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const s = await statusOf(id);
        if (s && !s.loggingIn && states.includes(s.state)) return s;
        await wait(100);
      }
      return statusOf(id);
    };
    const id = await t.call<string>(
      `mcp.save(${JSON.stringify({ name: 'OAuthFake', type: 'url', url: fake.url, auth: 'oauth', oauthClientId: fake.clientId })})`,
    );
    const before = await untilState(id, ['needsLogin', 'error', 'connected']);
    await t.call(`mcp.login(${JSON.stringify(id)})`);
    const after = await untilState(id, ['connected', 'error']);
    const listed = (await t.call<{ id: string; auth: string; status: { account?: string } }[]>('mcp.list()')).find(
      (x) => x.id === id,
    );
    await wait(300); // 登入資料交給 Main 加密保存
    const secretsFile = fs.readFileSync(path.join(ctx.userData, 'secrets.bin'), 'utf8');
    const mcpFile = fs.readFileSync(path.join(ctx.userData, 'mcp.json'), 'utf8');
    check(
      '13. MCP 登入（OAuth）：新增後「需要登入」→ 登入（Mastra 的 provider＋MCP SDK 的 auth()）→ 已連線、顯示帳號；登入資料加密保存（secrets.bin 有這筆、mcp.json 沒有 Token）',
      before?.state === 'needsLogin' &&
        after?.state === 'connected' &&
        listed?.auth === 'oauth' &&
        /@example\.com$/.test(listed?.status.account ?? '') &&
        secretsFile.includes(`mcp:${id}:oauth:`) &&
        !secretsFile.includes('access_token') &&
        !mcpFile.includes('access_token'),
      { 登入前: before?.state, 登入後: after?.state, 帳號: listed?.status.account, 錯誤: after?.error },
    );

    // 對話用這個伺服器的工具（允許）
    await t.call(`mcp.setToolPermission(${JSON.stringify(id)}, '*', 'allow')`);
    await t.call('threads.setCurrent(null)');
    const s = await t.send(`TOOLCALLS ${JSON.stringify([{ name: 'oauthfake_whoami', args: {} }])}`);
    let ev: ChatEvent[] = [];
    for (let i = 0; i < 300 && !ev.some((e) => e.type === 'finish'); i++) {
      ev = await t.eventsOf(s.runId);
      await wait(100);
    }
    const result = JSON.stringify(
      ev.filter((e) => e.type === 'toolResult').map((e) => (e.type === 'toolResult' ? e.result : null)),
    );
    const sent = (
      (llm.requests.filter((x) => x.body.stream).at(-1)?.body.tools as { function: { name: string } }[] | undefined) ??
      []
    ).map((x) => x.function.name);
    await t.call(`threads.delete(${JSON.stringify(s.threadId)})`).catch(() => {});

    // 改網址：舊的登入作廢，Main 刪掉登入資料、Agent 不沿用記憶體裡的 → 需要登入（07 §7.2，2026-12-11）
    await t.call(`mcp.save(${JSON.stringify({ id, name: 'OAuthFake', type: 'url', url: `${fake.url}?v=2` })})`);
    // （舊的 Token 還在的話會直接連上；重新連線時 Agent 會把找登入伺服器的資料存回 Main，所以不看 secrets.bin 有沒有這一筆）
    const moved = await untilState(id, ['needsLogin'], 15_000);
    check(
      '13. MCP 登入（OAuth）：改了網址，舊的登入作廢（Main 刪掉登入資料、Agent 不沿用記憶體裡的），回到「需要登入」',
      moved?.state === 'needsLogin',
      { 改網址後: moved?.state, 錯誤: moved?.error },
    );

    // 登出 → 需要登入；刪伺服器 → 登入資料一起刪
    await t.call(`mcp.logout(${JSON.stringify(id)})`);
    const out = await untilState(id, ['needsLogin', 'connected', 'error']);
    await t.call(`mcp.delete(${JSON.stringify(id)})`);
    await wait(300);
    const logs = ['main.log', 'agent.log'].map((x) => fs.readFileSync(path.join(ctx.logsDir, x), 'utf8')).join('');
    check(
      '13. MCP 登入（OAuth）：對話時用登入的帳號呼叫工具；登出後「需要登入」；刪伺服器後登入資料也刪；日誌沒有 Token 和登入網址',
      sent.includes('oauthfake_whoami') &&
        /@example\.com/.test(result) &&
        out?.state === 'needsLogin' &&
        !fs.readFileSync(path.join(ctx.userData, 'secrets.bin'), 'utf8').includes(`mcp:${id}:oauth:`) &&
        !logs.includes('access_token') &&
        !logs.includes('/authorize'),
      { 工具結果: result.slice(0, 80), 登出後: out?.state },
    );
  } finally {
    await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`).catch(() => {});
    await fake.close();
  }
}

/**
 * MCP 伺服器的登入過期 → 需要登入（UI-14、技術驗證 40）：伺服器不給 refresh token、Token 2 秒過期。
 * 整條路（打包後的 Agent，SDK 的 UnauthorizedError 判斷在打包後也要對）：對話用工具 → 過期 → 「需要登入」、跳登入的卡
 * → 卡片的「在瀏覽器登入」（chat.verifyLogin，自動測試用程式代替瀏覽器）→ 登入好 Main 自動接回 → 工具成功。
 * 這時主視窗還停在設定精靈（前面都不靠畫面），卡片的樣子由使用者在 dev 模式測
 */
export async function phaseMcpStepUp(t: Tools, check: Check) {
  const { startFakeOAuthMcp } = await import('../../../../../packages/core/src/testing/fake-oauth-mcp.js');
  const fake = await startFakeOAuthMcp({ clientId: 'selftest-stepup', tokenLifeMs: 2_000, noRefresh: true });
  const prevCurrent = await t.call<string | null>('threads.getCurrent()');
  let id = '';
  try {
    const statusOf = (sid: string) =>
      t.js<{ state: string; loggingIn?: boolean } | undefined>(
        `window.__mcp.filter(s => s.serverId === ${JSON.stringify(sid)}).at(-1)`,
      );
    const untilState = async (sid: string, states: string[], ms = 30_000) => {
      const t0 = Date.now();
      while (Date.now() - t0 < ms) {
        const s = await statusOf(sid);
        if (s && !s.loggingIn && states.includes(s.state)) return s;
        await wait(100);
      }
      return statusOf(sid);
    };
    id = await t.call<string>(
      `mcp.save(${JSON.stringify({ name: 'StepUp', type: 'url', url: fake.url, auth: 'oauth', oauthClientId: fake.clientId })})`,
    );
    await untilState(id, ['needsLogin', 'error', 'connected']);
    await t.call(`mcp.login(${JSON.stringify(id)})`);
    await untilState(id, ['connected', 'error']);
    await t.call(`mcp.setToolPermission(${JSON.stringify(id)}, '*', 'allow')`);
    await wait(2_300);
    await t.call('threads.setCurrent(null)');
    const s = await t.send(`TOOLCALLS ${JSON.stringify([{ name: 'stepup_whoami', args: {} }])}`);
    let ev: ChatEvent[] = [];
    const ask = () => ev.find((e) => e.type === 'approvalRequired');
    for (let i = 0; i < 300 && !ask(); i++) {
      ev = await t.eventsOf(s.runId);
      await wait(100);
    }
    const card = ask();
    const expired = await statusOf(id);
    await wait(300);
    if (card?.type === 'approvalRequired') await t.call(`chat.verifyLogin(${JSON.stringify(card.toolCallId)})`);
    for (let i = 0; i < 300 && !ev.some((e) => e.type === 'finish'); i++) {
      ev = await t.eventsOf(s.runId);
      await wait(100);
    }
    const result = JSON.stringify(
      ev.filter((e) => e.type === 'toolResult').map((e) => (e.type === 'toolResult' ? e.result : null)),
    );
    await wait(300);
    await t.call(`threads.delete(${JSON.stringify(s.threadId)})`).catch(() => {});
    check(
      '13. MCP 登入過期：工具過期 →「需要登入」、跳「需要登入」的卡 → 在瀏覽器登入 → 登入好自動接回、工具成功',
      card?.type === 'approvalRequired' &&
        card.login?.serverId === id &&
        expired?.state === 'needsLogin' &&
        /@example\.com/.test(result) &&
        ev.at(-1)?.type === 'finish',
      {
        卡片: card?.type === 'approvalRequired' ? card.reason : null,
        狀態: expired?.state,
        工具結果: result.slice(0, 80),
      },
    );
  } finally {
    if (id) await t.call(`mcp.delete(${JSON.stringify(id)})`).catch(() => {});
    await t.call(`threads.setCurrent(${JSON.stringify(prevCurrent)})`).catch(() => {});
    await fake.close();
  }
}
