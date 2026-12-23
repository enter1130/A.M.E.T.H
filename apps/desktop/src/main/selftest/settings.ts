// 自動測試：設定頁照使用者的操作走一遍——存不進去時的紅字、提供者、MCP 伺服器、任務、新增個人檔案、離開先問
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { nativeTheme } from 'electron';
import { mcpPreallowKey, type Profile, type TaskDraft } from '@projecta/shared';
import { blockWrites } from './block-writes.js';
import { type Ctx, until, wait, type Check, type Tools } from './common.js';
import { openScreen, type Screen } from './screen.js';

const q = JSON.stringify;
const CANT_SAVE = '存不進去，檔案可能正被別的程式使用，或沒有寫入的權限';

export async function phaseSettings(ctx: Ctx, t: Tools, check: Check) {
  const thread = await t.call<string | null>('threads.getCurrent()');
  const me = (await t.call<Profile>('profiles.getCurrent()')).id;
  const ui = await openScreen(t, ctx.win);
  try {
    await saveFails(ctx, t, check, ui, me);
    await providers(t, check, ui);
    await servers(ctx, t, check, ui);
    await login(t, check, ui);
    await taskPages(ctx, t, check, ui, me);
    await profilesAndLeave(ctx, t, check, ui, me);
  } finally {
    await ui.close();
    // 回對話頁：後面的檢查從這裡開始
    if (await t.js<boolean>(`!!document.querySelector('.settings')`))
      await t.js(`document.querySelector('.scat .foot').click(); true`);
    await t.call(`threads.setCurrent(${q(thread)})`);
    ctx.win.hide();
  }
}

/** 設定檔寫不進去（35-1）：原因在那一列下面、控制項是原本的值、實際上也沒有改；恢復後存別的不會把它帶進去 */
async function saveFails(ctx: Ctx, t: Tools, check: Check, ui: Screen, me: string) {
  const file = (n: string) => path.join(ctx.userData, n);
  const json = (n: string) => JSON.parse(fs.readFileSync(file(n), 'utf8')) as Record<string, unknown>;
  const ws = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'projectA-selftest-settings-')));
  await t.call(`folders.add(${q(ws)})`);
  const server = await t.call<string>(`mcp.save(${q({ name: 'Off', type: 'local', command: 'no-such' })})`);
  await t.call(`mcp.setEnabled(${q(server)}, false)`);
  const old = await t.call<{ maxSteps: number; appearance: string }>('app.getSettings()');
  const theme = nativeTheme.themeSource;

  const undo = ['settings.json', 'profiles.json', 'tasks.json', 'providers.json'].map((n) => blockWrites(file(n)));
  const errs: Record<string, string | null> = {};
  const seen: Record<string, unknown> = {};
  try {
    await ui.cat('一般');
    await ui.click(ui.inRow('步數上限', '[aria-label="增加"]'));
    errs['步數上限'] = await ui.err('步數上限');
    seen['步數'] = await ui.read(`${ui.inRow('步數上限', '.stepper span')}?.textContent`);
    await ui.click(ui.inRow('外觀', '.seg button:not(.on)'));
    errs['外觀'] = await ui.err('外觀');
    await ui.click(ui.inRow('開機自動啟動', '.switch'));
    errs['開機自動啟動'] = await ui.err('開機自動啟動');
    seen['開機'] = await ui.on('開機自動啟動');

    await ui.click(ui.el('.scat .acct'));
    await ui.fill(ui.inRow('怎麼稱呼你', 'input'), '小華');
    await ui.blur();
    errs['怎麼稱呼你'] = await ui.err('怎麼稱呼你');

    await ui.cat('助理設定');
    await ui.click(ui.inRow('整理長對話', '.switch'));
    errs['整理長對話'] = await ui.err('整理長對話');
    seen['整理'] = await ui.on('整理長對話');

    await ui.cat('授權資料夾');
    await ui.click(ui.inRow(path.basename(ws), '.act'));
    errs['授權資料夾'] = await ui.err(path.basename(ws));

    await ui.cat('MCP 伺服器');
    await ui.click(ui.inRow('Off', '.switch'));
    errs['MCP 開關'] = await ui.err('Off');
    seen['MCP'] = await ui.on('Off');

    await ui.cat('LLM 提供者');
    await ui.click(ui.el('.gr.link', '新增提供者'));
    await ui.fill(ui.inRow('名稱', 'input'), '存不進去的');
    await ui.click(ui.el('.frm .btn.pri', '新增'));
    errs['新增提供者'] = await ui.formErr();
    await ui.click(ui.el('.frm .btn', '取消'));

    await ui.cat('任務');
    await ui.click(ui.el('.gr.link', '新增任務'));
    await ui.fill(ui.inRow('名稱', 'input'), '存不進去的任務');
    await ui.click(ui.el('[aria-label="什麼時候"] button', '重複'));
    await ui.fill(ui.inRow('提醒內容', 'input'), '喝水');
    await ui.click(ui.el('.frm .btn.pri', '新增'));
    errs['新增任務'] = await ui.formErr();
    await ui.click(ui.el('.frm .btn', '取消'));
  } finally {
    undo.forEach((f) => f());
  }
  // 恢復後改別的：剛才沒存進去的不會跟著進檔案
  await t.call('app.setLaunchAtLogin(false)');
  await t.call(`profiles.update(${q({ id: me, assistantName: '' })})`);
  const now = await t.call<{ maxSteps: number; appearance: string }>('app.getSettings()');
  const p = await t.call<Profile & { mcpServers?: string[] }>('profiles.getCurrent()');
  const saved = json('settings.json');
  const folders = await t.call<{ path: string }[]>('folders.list()');
  const names = (await t.call<{ name: string }[]>('providers.list()')).map((x) => x.name);
  await t.call(`folders.remove(${q(ws)})`);
  await t.call(`mcp.delete(${q(server)})`);
  fs.rmSync(ws, { recursive: true, force: true });
  const secrets = Object.keys(json('secrets.bin'));
  check(
    '35-1. 設定檔寫不進去：每一頁都在那一列（表單在按鈕左邊）寫原因；控制項、實際的設定都是原本的，之後存別的不會帶進去',
    Object.values(errs).every((e) => e === CANT_SAVE) &&
      seen['步數'] === String(old.maxSteps) &&
      seen['開機'] === 'false' &&
      seen['整理'] === 'true' &&
      seen['MCP'] === 'false' &&
      nativeTheme.themeSource === theme &&
      now.maxSteps === old.maxSteps &&
      now.appearance === old.appearance &&
      saved.maxSteps === old.maxSteps &&
      saved.appearance === old.appearance &&
      p.nickname === '小明' &&
      p.organizeHistory !== false &&
      folders.some((f) => f.path === ws) &&
      !names.includes('存不進去的') &&
      ctx.tasks.listFor(me).length === 0 &&
      secrets.filter((n) => n.startsWith('provider:')).length === names.length,
    { 原因: errs, 畫面: seen, 稱呼: p.nickname, 提供者: names },
  );
}

/** 提供者：打字找和鍵盤選（43-1）、換種類先問並清掉模型（35-2）、Key 有問題寫在助理設定（35-3） */
async function providers(t: Tools, check: Check, ui: Screen) {
  const model = (await t.call<Profile>('profiles.getCurrent()')).model!;
  await ui.cat('LLM 提供者');
  await ui.click(ui.el('.gr.link', '新增提供者'));
  const shown = () => ui.read<string>(`${ui.inRow('提供者', '.pvin')}?.value`);
  const options = () => ui.read<string[]>(`[...document.querySelectorAll('.pvpop .pvop')].map((e) => e.textContent)`);
  const hi = () => ui.read<string>(`document.querySelector('.pvpop .pvop.hi')?.textContent`);
  await ui.focus(ui.inRow('提供者', '.pvin'));
  const short = (await options()) ?? [];
  await ui.type('mistral');
  const found = (await options()) ?? [];
  await ui.key('ArrowDown');
  const second = await hi();
  await ui.key('ArrowUp');
  const first = await hi();
  await ui.key('Enter');
  const picked = await shown();
  await ui.focus(ui.inRow('提供者', '.pvin'));
  await ui.type('沒有這種');
  const none = await ui.read<string>(`document.querySelector('.pvnone')?.textContent`);
  await ui.key('Escape');
  const kept = await shown();
  await ui.blur();
  check(
    '43-1. 「提供者」欄位：點開是短清單；打字從全部的找；方向鍵移動、Enter 選；找不到會說；Esc 只關清單',
    short.length > 1 &&
      short.length < 20 &&
      found.length > 0 &&
      found.every((x) => /mistral/i.test(x)) &&
      first === found[0] &&
      (found.length === 1 || second === found[1]) &&
      picked === found[0] &&
      none === '找不到「沒有這種」' &&
      kept === picked,
    { 短清單: short.length, 找到: found, 選了: picked, 找不到: none },
  );

  // 換種類：這個個人檔案正在用它
  const pid = await t.call<string>(
    `providers.save(${q({ kind: 'openai-compatible', name: '換種類', url: 'http://127.0.0.1:9/v1', key: 'K-OLD' })})`,
  );
  await t.call(`providers.setModel(${q({ providerId: pid, model: 'm', vision: false, reasoning: false })})`);
  await t.js(`document.querySelector('.back').click(); true`); // 新增的表單改過：先問
  await ui.answer('放棄');
  await ui.click(ui.inRow('換種類'));
  const pick = async (name: string) => {
    await ui.focus(ui.inRow('提供者', '.pvin'));
    await ui.type(name);
    await ui.key('Enter');
  };
  await pick('Anthropic');
  const asked = await ui.dialog();
  await ui.answer('取消');
  const stay = await shown();
  await pick('Anthropic');
  await ui.answer('換種類');
  const changed = await shown();
  await ui.click(ui.el('.frm .btn.pri', '儲存'));
  await until(async () => (await ui.title()) === 'LLM 提供者', 5_000);
  const after = (await t.call<{ id: string; kind: string; hasKey: boolean }[]>('providers.list()')).find(
    (x) => x.id === pid,
  );
  const cleared = (await t.call<Profile>('profiles.getCurrent()')).model;
  check(
    '35-2. 提供者換種類：先問（Key 會清掉、哪個個人檔案要重選模型）；取消就不換；儲存後 Key 和模型都清掉',
    !!asked?.includes('換成「Anthropic」？') &&
      asked.includes('原本的 API Key 會清掉') &&
      asked.includes('用這個提供者，要重新選模型') &&
      stay !== changed &&
      after?.kind === 'anthropic' &&
      !after.hasKey &&
      cleared === null,
    { 問: asked, 取消後: stay, 換了後: changed, 存了: after, 模型: cleared },
  );

  await ui.cat('助理設定');
  await ui.act(ui.inRow('LLM 提供者', 'select'), `__ui.set(e, ${q(pid)})`);
  const why = await ui.err('LLM 提供者');
  await t.call(`providers.setModel(${q(model)})`);
  await t.call(`providers.delete(${q(pid)})`);
  check(
    '35-3. 助理設定選了沒有 Key 的提供者：下面紅字寫要到哪裡設定',
    why === '「換種類」還沒有 API Key，到「LLM 提供者」設定',
    { 紅字: why },
  );
}

const fake = (name: string, secrets: Record<string, string> = {}) => ({
  name,
  type: 'local',
  command: process.execPath,
  args: [path.join(import.meta.dirname, 'fake-mcp.js')],
  secrets: { ELECTRON_RUN_AS_NODE: '1', ...secrets },
});
interface Listed {
  id: string;
  name: string;
  secretNames: string[];
  oauthClientId?: string;
  oauthClientSecretSet?: boolean;
  status?: { state: string; signedIn?: boolean; loggingIn?: boolean };
}
const listMcp = (t: Tools) => t.call<Listed[]>('mcp.list()');
const untilMcp = (t: Tools, id: string, ok: (m: Listed) => boolean) =>
  until(async () => (await listMcp(t)).some((m) => m.id === id && ok(m)), 30_000);

/** MCP：機密一組一列（36-1）、貼上 JSON（36-2）、沒連上時（36-3）、刪除確認（36-4） */
async function servers(ctx: Ctx, t: Tools, check: Check, ui: Screen) {
  const id = await t.call<string>(`mcp.save(${q(fake('設定頁', { ONE: '1', TWO: '2' }))})`);
  await untilMcp(t, id, (m) => m.status?.state === 'connected');
  await ui.cat('MCP 伺服器');
  await ui.click(ui.inRow('設定頁'));
  await ui.click(ui.inRow('連線設定'));
  const can = () => ui.read<boolean>(`!${ui.el('.frm .btn.pri', '儲存')}.disabled`);
  const keyNote = () => ui.read<string>(`${ui.el('.gnote')}?.textContent`);
  const saved0 = await ui.read<string>(`${ui.inRow('ONE', '.val')}?.textContent`);
  await ui.click(ui.inRow('ONE', '.lnk'));
  const needValue = [await keyNote(), await can()];
  await ui.fill(ui.inRow('ONE', 'input'), 'new');
  await ui.click(ui.inRow('TWO', '.act'));
  await ui.click(ui.el('.gr.link', '加一組'));
  await ui.fill(ui.el('.kname'), 'ONE');
  await ui.fill(`${ui.el('.kname')}.closest('.gr').querySelector('[type=password]')`, '3');
  const dup = [await keyNote(), await can()];
  await ui.fill(ui.el('.kname'), 'THREE');
  const okay = await can();
  await ui.click(ui.el('.frm .btn.pri', '儲存'));
  const back = await ui.waitFor(ui.inRow('連線設定'));
  const names = (await listMcp(t)).find((m) => m.id === id)?.secretNames;
  await untilMcp(t, id, (m) => m.status?.state === 'connected');
  check(
    '36-1. MCP 的機密一組一列：已設定、更換、移除、加一組；沒填值、名稱重複時說明並擋下；存了只看得到名稱',
    saved0 === '已設定' &&
      q(needValue) === q(['「ONE」要填值', false]) &&
      q(dup) === q(['「ONE」重複了', false]) &&
      okay === true &&
      back &&
      q(names) === q(['ELECTRON_RUN_AS_NODE', 'ONE', 'THREE']),
    { 原本: saved0, 沒填值: needValue, 重複: dup, 存了: names },
  );

  // 貼上 JSON：第二個跟已有的同名
  const before = (await listMcp(t)).length;
  await ui.cat('MCP 伺服器');
  await ui.click(ui.el('.gr.link', '新增伺服器'));
  const paste = (second: string) =>
    q({ mcpServers: { 新的: { command: 'no-such-a' }, [second]: { command: 'no-such-b', env: { K: 'v' } } } });
  await ui.fill(ui.el('.gr.col textarea'), paste('設定頁'));
  await ui.click(ui.el('.frm .btn.pri', '檢查'));
  await ui.click(ui.el('.frm .btn.pri', '新增 2 個伺服器'));
  const why = await ui.formErr();
  const none = (await listMcp(t)).length === before;
  await ui.fill(ui.el('.gr.col textarea'), paste('第二台'));
  await ui.click(ui.el('.frm .btn.pri', '檢查'));
  await ui.click(ui.el('.frm .btn.pri', '新增 2 個伺服器'));
  const both = await ui.waitFor(ui.inRow('第二台'));
  for (const m of await listMcp(t)) if (['新的', '第二台'].includes(m.name)) await t.call(`mcp.delete(${q(m.id)})`);
  check(
    '36-2. 貼上 JSON：有一個不行就都不新增、說是哪一個；改好再按，兩個都新增並回到清單',
    !!why?.startsWith('「設定頁」：') && none && both,
    { 原因: why, 沒有新增: none, 之後: both },
  );

  // 沒連上：看得到上次的工具、能設權限；任務表單、Skill 標出來
  const good = { ...fake('設定頁'), id, secrets: undefined };
  await t.call(`mcp.save(${q({ ...good, command: 'projecta-no-such-command' })})`);
  await untilMcp(t, id, (m) => m.status?.state === 'error');
  const off = await t.call<string>(`mcp.save(${q({ name: '關著的', type: 'local', command: 'no-such' })})`);
  await t.call(`mcp.setEnabled(${q(off)}, false)`);
  const skill = await t.call<string>(
    `skills.save(${q({ name: '要用它', description: '測試', instructions: '測試', references: [], mcp: [{ id, name: '設定頁' }] })})`,
  );
  const draft: TaskDraft = {
    name: '用到它的任務',
    trigger: { kind: 'manual' },
    action: { kind: 'run', prompt: '測試' },
    allow: [mcpPreallowKey(id, 'echo')],
  };
  await ui.cat('MCP 伺服器');
  await ui.click(ui.inRow('設定頁'));
  await ui.waitFor(ui.el('.gnote', '上次連上時的'));
  const state = await ui.err('狀態');
  const last = await ui.read<string>(`${ui.el('.gnote', '上次連上時的')}?.textContent`);
  await ui.click(`${ui.inRow('echo')}.querySelectorAll('.seg button')[0]`);
  await wait(300);
  const perms = await t.call<{ name: string; permission: string }[]>(`mcp.listTools(${q(id)})`);
  await t.call(`mcp.setToolPermission(${q(id)}, 'echo', 'ask')`);
  const saveTask = await t.call<string>(`tasks.save(${q(draft)})`);
  const allowed = ctx.tasks.get(saveTask)?.allow;
  await ui.cat('任務');
  await ui.click(ui.el('.gr.link', '新增任務'));
  await ui.click(ui.el('[aria-label="做什麼"] button', '讓助理做事'));
  await ui.waitFor(ui.inRow('設定頁'));
  const inTask = { 沒連上: await ui.note('設定頁'), 關著: await ui.note('關著的') };
  await ui.click(ui.el('.frm .btn', '取消'));
  await ui.cat('Skill');
  await ui.waitFor(ui.inRow('要用它'));
  const tag = await ui.read<string>(`${ui.inRow('要用它', '.stag.need')}?.textContent`);
  check(
    '36-3. MCP 沒連上：狀態寫原因、上次的工具還能設權限；任務表單列出每一台的狀況；Skill 標「沒連上」',
    !!state &&
      !/projecta-no-such-command|ENOENT/.test(state) &&
      last === '上次連上時的 3 個工具，現在就能先設定。' &&
      perms.find((x) => x.name === 'echo')?.permission === 'allow' &&
      inTask['沒連上'] === '打開了 0 個工具' &&
      /已關閉/.test(inTask['關著'] ?? '') &&
      tag === '沒連上',
    { 狀態: state, 工具: last, 任務表單: inTask, Skill: tag },
  );

  // 刪除：列出受影響的
  await ui.cat('MCP 伺服器');
  await ui.click(ui.inRow('設定頁'));
  await ui.click(ui.el('.gr.danger', '刪除這個伺服器'));
  const ask = await ui.dialog();
  await ui.answer('刪除');
  await until(async () => !(await listMcp(t)).some((m) => m.id === id), 5_000);
  const dropped = ctx.tasks.get(saveTask)?.allow;
  const title = await ui.title();
  check(
    '36-4. 刪除 MCP 伺服器：確認列出需要它的 Skill、打開它的工具的任務；刪掉後任務的那個工具也關掉、回到清單',
    !!allowed?.length &&
      !!ask?.includes('Skill「要用它」需要它') &&
      ask.includes('任務「用到它的任務」打開的 設定頁 工具會一起關掉') &&
      !dropped?.length &&
      title === 'MCP 伺服器',
    { 問: ask, 任務原本: allowed, 任務之後: dropped, 頁面: title },
  );
  await t.call(`mcp.delete(${q(off)})`);
  await t.call(`skills.delete(${q(skill)})`);
  await t.call(`tasks.remove(${q(saveTask)})`);
}

/** MCP 登入那一列（36-5）、用戶端 ID 和密鑰（36-6） */
async function login(t: Tools, check: Check, ui: Screen) {
  const { startFakeOAuthMcp } = await import('../../../../../packages/core/src/testing/fake-oauth-mcp.js');
  const hang = await startFakeOAuthMcp({ clientId: 'c', hangAuthorize: true });
  const real = await startFakeOAuthMcp({ clientId: 'c' });
  const save = (o: object) =>
    t.call<string>(`mcp.save(${q({ type: 'url', auth: 'oauth', oauthClientId: 'c', ...o })})`);
  const a = await save({ name: '登入中', url: hang.url });
  const b = await save({ name: '登得進去', url: real.url });
  try {
    const button = () => ui.read<string>(`${ui.inRow('帳號', 'button')}?.textContent`);
    const open = async (name: string, id: string) => {
      await untilMcp(t, id, (m) => m.status?.state === 'needsLogin');
      await ui.cat('MCP 伺服器');
      await ui.click(ui.inRow(name));
      await ui.click(ui.inRow('帳號', '.btn.pri'));
    };
    await open('登入中', a);
    await ui.waitFor(ui.el('.gr .btn', '取消登入'));
    const waiting = { 帳號: await ui.note('帳號'), 狀態: await ui.note('狀態') };
    // 等登入時改名：擋下
    await ui.click(ui.inRow('連線設定'));
    await ui.fill(ui.inRow('名稱', 'input'), '改名');
    await ui.click(ui.el('.frm .btn.pri', '儲存'));
    const blocked = await ui.formErr();
    await ui.click(ui.el('.frm .btn', '取消'));
    await ui.click(ui.inRow('帳號', 'button'));
    await ui.waitFor(ui.el('.gr .btn', '在瀏覽器登入'));
    const cancelled = await ui.err('帳號');

    await open('登得進去', b);
    await ui.waitFor(ui.el('.gr .btn', '登出'), 30_000);
    const account = await ui.note('帳號');
    // 伺服器連不上也能登出
    await real.close();
    await ui.click(ui.inRow('狀態', '.btn'));
    await untilMcp(t, b, (m) => m.status?.state === 'error');
    const down = await button();
    await ui.click(ui.inRow('帳號', 'button'));
    await untilMcp(t, b, (m) => !m.status?.signedIn);
    await wait(300);
    const out = await button();
    check(
      '36-5. MCP 登入：等瀏覽器時寫等待中、可以取消、不能改設定；取消寫原因；登入後看得到帳號；伺服器連不上也能登出',
      waiting['帳號'] === '在瀏覽器登入完，會自動回到這裡' &&
        waiting['狀態'] === '等你在瀏覽器登入…' &&
        /登入/.test(blocked ?? '') &&
        !!cancelled &&
        /@example\.com$/.test(account ?? '') &&
        down === '登出' &&
        out === '在瀏覽器登入',
      { 等待: waiting, 改名: blocked, 取消: cancelled, 帳號: account, 連不上時: down, 登出後: out },
    );

    // 用戶端 ID、密鑰
    const advanced = async () => {
      await ui.click(ui.inRow('連線設定'));
      await ui.click(ui.el('.gr.link', '進階設定'));
    };
    const info = async () => (await listMcp(t)).find((m) => m.id === b);
    const saveForm = async () => {
      await ui.click(ui.el('.frm .btn.pri', '儲存'));
      await ui.waitFor(ui.inRow('狀態'));
    };
    await advanced();
    await ui.fill(ui.inRow('用戶端 ID', 'input'), 'other');
    const warnId = await ui.note('用戶端 ID');
    await ui.fill(ui.inRow('用戶端密鑰', 'input'), 'S1');
    const warnSecret = await ui.note('用戶端密鑰');
    await saveForm();
    const set = await info();
    await advanced();
    const shown = await ui.read<string>(`${ui.inRow('用戶端密鑰', '.val')}?.textContent`);
    await ui.click(ui.inRow('用戶端密鑰', '.act'));
    const clearing = await ui.read<string>(`${ui.inRow('用戶端密鑰', '.val')}?.textContent`);
    await saveForm();
    const gone = await info();
    check(
      '36-6. OAuth 用戶端 ID 和密鑰：改了寫要重新登入；存了只寫「已設定」；清除要儲存後才生效',
      warnId === '改了用戶端 ID，要重新登入' &&
        warnSecret === '改了用戶端密鑰，要重新登入' &&
        set?.oauthClientId === 'other' &&
        set.oauthClientSecretSet === true &&
        shown === '已設定' &&
        clearing === '儲存後清除' &&
        !gone?.oauthClientSecretSet,
      { 改ID: warnId, 改密鑰: warnSecret, 存了: set, 顯示: shown, 清除: clearing },
    );
  } finally {
    for (const id of [a, b]) await t.call(`mcp.delete(${q(id)})`).catch(() => {});
    await hang.close();
    await real.close().catch(() => {});
  }
}

/** 任務頁：沒填日期（32-1）、修改和刪除等待中的提醒（32-2）、最近執行的對話刪掉了（43-2） */
async function taskPages(ctx: Ctx, t: Tools, check: Check, ui: Screen, me: string) {
  await ui.cat('任務');
  await ui.click(ui.el('.gr.link', '新增任務'));
  await ui.fill(ui.inRow('名稱', 'input'), '沒日期');
  await ui.click(ui.el('[aria-label="什麼時候"] button', '單次'));
  await ui.fill(ui.inRow('提醒內容', 'input'), '開會');
  const why = await ui.err('日期');
  const off = await ui.read<boolean>(`${ui.el('.frm .btn.pri', '新增')}.disabled`);
  check('32-1. 單次任務沒填日期：日期下面寫原因、「新增」不能按', !!why && off === true, { 原因: why, 灰掉: off });
  await ui.click(ui.el('.frm .btn', '取消'));

  const at = new Date(Date.now() + 86_400_000).toISOString();
  const id = await t.call<string>(
    `tasks.save(${q({ name: '明天的提醒', trigger: { kind: 'once', at }, action: { kind: 'remind', text: '開會' } })})`,
  );
  await ui.waitFor(ui.inRow('明天的提醒'));
  await ui.click(ui.inRow('明天的提醒'));
  await ui.fill(ui.inRow('提醒內容', 'input'), '開會改地點');
  await ui.click(ui.el('.frm .btn.pri', '儲存'));
  await ui.waitFor(ui.inRow('明天的提醒'));
  const edited = ctx.tasks.get(id)?.action;
  await ui.click(ui.inRow('明天的提醒'));
  await ui.click(ui.el('.frm .btn.del', '刪除這個任務'));
  const ask = await ui.dialog();
  await ui.answer('刪除');
  const gone = await until(() => !ctx.tasks.get(id), 5_000);
  check(
    '32-2. 等待中的單次提醒：點了編輯、存得進去；刪除先問',
    edited?.kind === 'remind' && edited.text === '開會改地點' && !!ask?.includes('刪除「明天的提醒」？') && gone,
    { 改了: edited, 問: ask, 刪掉: gone },
  );

  const task = ctx.tasks.save(me, null, {
    name: '跑過的',
    trigger: { kind: 'manual' },
    action: { kind: 'run', prompt: '任務的指令' },
  });
  const run = await t.call<{ runId: string; threadId: string }>(`chat.send(${q({ text: '', task: task.id })})`);
  await t.untilFinish(run.runId);
  await until(() => ctx.tasks.get(task.id)?.runs?.[0]?.status === 'done', 5_000);
  await t.call(`threads.delete(${q(run.threadId)})`);
  await ui.waitFor(ui.inRow('跑過的'));
  await ui.click(ui.inRow('跑過的'));
  const text = await ui.read<string>(`[...document.querySelectorAll('.gtitle')]
    .find((e) => e.textContent === '最近執行')?.nextElementSibling?.textContent`);
  await ui.click(ui.el('.frm .btn', '取消'));
  ctx.tasks.remove(task.id, me);
  check('43-2. 刪掉對話後：任務的「最近執行」寫「對話已刪除」', !!text?.includes('完成 · 對話已刪除'), {
    那一列: text,
  });
}

/** 新增個人檔案的表單（39-1）、側欄「設定」回到上次的分類（35-4）、改到一半點別的個人檔案的通知先問（37-8） */
async function profilesAndLeave(ctx: Ctx, t: Tools, check: Check, ui: Screen, me: string) {
  await ui.cat('Skill');
  await ui.click(ui.el('.scat .foot'));
  await ui.click(ui.el('.side .foot'));
  const again = await ui.title();
  check('35-4. 側欄「設定」回到上次的分類', again === 'Skill', { 打開的是: again });

  await ui.click(ui.el('.scat .foot'));
  const openForm = async () => {
    await ui.click(ui.el('.side .acct button'));
    await ui.click(ui.el('.pmenu .mi', '新增個人檔案'));
    await ui.waitFor(ui.inRow('怎麼稱呼你'));
  };
  const count = async () => (await t.call<unknown[]>('profiles.list()')).length;
  const n = await count();
  await openForm();
  await ui.fill(ui.inRow('名稱', 'input'), '填一半');
  await ui.click(ui.el('.back'));
  const ask = await ui.dialog();
  await ui.answer('繼續編輯');
  const kept = await ui.read<string>(`${ui.inRow('名稱', 'input')}?.value`);
  await ui.click(ui.el('.frm .btn', '取消'));
  const toChat = !(await ui.has(`document.querySelector('.settings')`));
  const notMade = (await count()) === n;
  await openForm();
  await ui.fill(ui.inRow('名稱', 'input'), '表單建的');
  await ui.act(ui.inRow('模型', 'select'), `__ui.set(e, 'other-model')`);
  await ui.click(ui.el('.frm .btn.pri', '新增'));
  await until(async () => (await t.call<Profile>('profiles.getCurrent()')).name === '表單建的', 5_000);
  const made = await t.call<Profile>('profiles.getCurrent()');
  const title = await ui.title();
  check(
    '39-1. 新增個人檔案的表單：填到一半返回先問、繼續編輯內容還在；取消不建立；選了模型再新增會切過去、停在個人檔案頁',
    !!ask?.includes('要放棄沒儲存的變更嗎？') &&
      kept === '填一半' &&
      toChat &&
      notMade &&
      made.name === '表單建的' &&
      made.model?.model === 'other-model' &&
      title === '個人檔案',
    { 問: ask, 內容: kept, 取消回對話: toChat, 建立: made.name, 模型: made.model?.model, 頁面: title },
  );

  // 換回來；新的個人檔案有一個提醒到點，這邊表單改到一半
  await t.call(`profiles.setCurrent(${q(me)})`);
  await ui.cat('任務');
  await ui.click(ui.el('.gr.link', '新增任務'));
  await ui.fill(ui.inRow('名稱', 'input'), '改到一半');
  const from = ctx.notes.length;
  ctx.tasks.save(made.id, null, {
    name: '別的檔案的',
    trigger: { kind: 'once', at: new Date(Date.now() + 1_000).toISOString() },
    action: { kind: 'remind', text: '別的檔案的' },
  });
  ctx.scheduler.reschedule();
  await until(() => ctx.notes.length > from, 6_000);
  const note = ctx.notes[from];
  note?.click();
  const leave = await ui.dialog();
  await ui.answer('繼續編輯');
  const stay = (await t.call<Profile>('profiles.getCurrent()')).id === me;
  const typed = await ui.read<string>(`${ui.inRow('名稱', 'input')}?.value`);
  note?.click();
  await ui.answer('放棄');
  const moved = await until(async () => (await t.call<Profile>('profiles.getCurrent()')).id === made.id, 5_000);
  await t.call(`profiles.setCurrent(${q(me)})`);
  await t.call(`profiles.delete(${q(made.id)})`);
  check(
    '37-8. 表單改到一半點別的個人檔案的通知：先問；繼續編輯就不換、內容還在；放棄才換過去',
    note?.title === '提醒：別的檔案的（表單建的）' &&
      !!leave?.includes('「新增任務」改過的內容還沒儲存') &&
      stay &&
      typed === '改到一半' &&
      moved,
    { 通知: note?.title, 問: leave, 沒換: stay, 內容: typed, 放棄後: moved },
  );
}
