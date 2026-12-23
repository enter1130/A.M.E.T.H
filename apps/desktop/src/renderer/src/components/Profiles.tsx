// 個人檔案（10 §3、§4.1、§5）和一般設定（10 §4.7）；外觀見 UI-03
import { useEffect, useState } from 'react';
import {
  ACCENT_COLORS,
  MAX_STEPS_DEFAULT,
  MAX_STEPS_RANGE,
  NAME_MAX,
  nameProblem,
  PROFILE_TYPES,
  type AccentColor,
  type AppInfo,
  type Appearance,
  type ModelChoice,
  type ProfileSummary,
  type ProfileType,
} from '@projecta/shared';
import { api, type AppState } from '../state';
import { leaveNow, useEditing } from './leave';
import { ModelRows } from './ModelRows';
import { FolderRows } from './Folders';
import { runChat } from './chatErr';
import { Confirm, DangerRow } from './Alert';
import { IcCheck } from './icons';
import { Menu, type MenuState } from './Menu';
import { darkQuery } from '../page';
import { Avatar, colorOf, FormActions, Lbl, PAGE_HINT, Seg, Switch } from './controls';
import { useErr, useRowErrs } from './useErr';

const typeLabel = (t?: string) => PROFILE_TYPES.find(([v]) => v === t)?.[1] ?? '其他';

/** 強調色套到整個畫面（UI-03）：有白字的填色用較深的色；文字連結在深色模式用較亮的色 */
export function useAccent(color?: AccentColor) {
  useEffect(() => {
    const apply = () => {
      const c = colorOf(color);
      const text = darkQuery.matches ? c.dark : c.fill;
      const r = document.documentElement.style;
      r.setProperty('--accent', text);
      r.setProperty('--accent-fill', c.fill);
      r.setProperty('--accent-hover', c.fill);
      r.setProperty('--accent-soft', `color-mix(in srgb, ${text} 12%, transparent)`);
      r.setProperty('--focus', `color-mix(in srgb, ${text} 45%, transparent)`);
    };
    apply();
    darkQuery.addEventListener('change', apply);
    return () => darkQuery.removeEventListener('change', apply);
  }, [color]);
}

/** 側欄最上面的個人檔案選單（UI-04）：打勾的是目前的；點一下切換；新增、管理。換不了的原因寫在輸入膠囊上方（UI-38 ⑧） */
export function ProfileMenu({ s, m }: { s: AppState; m: MenuState }) {
  const go = async (p: ProfileSummary) => {
    m.close();
    if (p.id !== s.profile?.id) await runChat(() => api.profiles.switchTo(p.id), '換不了個人檔案');
  };
  return (
    <Menu m={m} className="menu pmenu">
      {s.profiles.map((p) => (
        <div
          key={p.id}
          className="mi"
          role="menuitemradio"
          aria-checked={p.id === s.profile?.id}
          onClick={() => void go(p)}
        >
          <IcCheck hidden={p.id !== s.profile?.id} />
          <Avatar name={p.name} color={p.color} small />
          {p.name}
          {p.hasMissed && <i className="mdot" aria-label="有錯過的任務" />}
          <small>{typeLabel(p.type)}</small>
        </div>
      ))}
      <div className="msep" />
      <div
        className="mi"
        role="menuitem"
        onClick={() => {
          m.close();
          s.newProfile();
        }}
      >
        <span className="ck no" />
        新增個人檔案…
      </div>
      <div
        className="mi"
        role="menuitem"
        onClick={() => {
          m.close();
          s.setView({ page: 'settings', cat: 'profile' });
        }}
      >
        <span className="ck no" />
        管理個人檔案…
      </div>
    </Menu>
  );
}

/**
 * 設定頁「個人檔案」（10 §4.1、UI-03、UI-35）：一個設定值改了就存（打字的欄位離開時存），不顯示「已儲存」；
 * 存不進去、刪不掉的原因在那一列下面
 */
export function ProfilePage({ s }: { s: AppState }) {
  const p = s.profile;
  const [name, setName] = useState(p?.name ?? '');
  const [nick, setNick] = useState(p?.nickname ?? '');
  const [askDel, setAskDel] = useState(false);
  const rows = useRowErrs();

  // 換個人檔案時重新帶入
  useEffect(() => {
    setName(p?.name ?? '');
    setNick(p?.nickname ?? '');
  }, [p?.id]);

  if (!p) return null;
  const n = name.trim();
  const nameErr = nameProblem(
    n,
    s.profiles.filter((x) => x.id !== p.id).map((x) => x.name),
    '個人檔案',
  );
  /** 存一個設定值：存不進去的原因在 row 那一列下面 */
  const save = (row: string, u: Omit<Parameters<typeof api.profiles.update>[0], 'id'>) =>
    void rows.run(row, () => api.profiles.update({ id: p.id, ...u }));
  const only = s.profiles.length <= 1;

  return (
    <>
      <div className="group">
        <div className="gr phead">
          <Avatar name={p.name} color={p.color} />
          <span className="lbl">
            <b>{p.name}</b>
            <small>{typeLabel(p.type)} · 個人檔案</small>
          </span>
        </div>
      </div>
      <div className="group">
        <div className="gr">
          <Lbl err={nameErr || rows.of('name')}>名稱</Lbl>
          <input
            type="text"
            maxLength={NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
            // 離開欄位才存（側欄、頭像一起換）；不合格時紅字說明，不存
            onBlur={() => !nameErr && n !== p.name && save('name', { name: n })}
          />
        </div>
        <div className="gr">
          <Lbl err={rows.of('nick')} note="新對話打招呼和助理稱呼你時用，可以不填">
            怎麼稱呼你
          </Lbl>
          <input
            type="text"
            maxLength={NAME_MAX}
            placeholder="例如：小明"
            value={nick}
            onChange={(e) => setNick(e.target.value)}
            onBlur={() => nick.trim() !== p.nickname && save('nick', { nickname: nick.trim() })}
          />
        </div>
        <div className="gr">
          <Lbl err={rows.of('type')}>類型</Lbl>
          <Seg label="類型" value={p.type} items={PROFILE_TYPES} onPick={(v) => save('type', { type: v })} />
        </div>
        <div className="gr">
          <Lbl err={rows.of('color')}>強調色</Lbl>
          <div className="swatches">
            {ACCENT_COLORS.map((c) => (
              <button
                key={c.id}
                aria-label={c.name}
                title={c.name}
                className={c.id === p.color ? 'on' : ''}
                style={{ background: c.fill }}
                onClick={() => save('color', { color: c.id })}
              />
            ))}
          </div>
        </div>
      </div>
      <div className="group">
        <DangerRow
          label="刪除個人檔案…"
          off={only && '至少要保留一個個人檔案'}
          err={rows.of('del')}
          onClick={() => setAskDel(true)}
        />
      </div>
      <Confirm
        open={askDel}
        onClose={() => setAskDel(false)}
        title={`刪除「${p.name}」？`}
        text="對話、記憶、任務、MCP 登入和設定都會刪除，無法復原；助理的資料夾會移到資源回收筒。"
        onConfirm={async () => {
          // 刪掉後回到對話：換成剩下的個人檔案上次開著的對話（Main 已經切好）
          if (await rows.run('del', () => api.profiles.delete(p.id))) s.setView({ page: 'chat' });
        }}
      />
    </>
  );
}

/**
 * 新增個人檔案的表單（UI-39）：名稱、稱呼、類型、強調色（還沒用過的）、模型（預設帶目前個人檔案的）、授權資料夾（預設空的）；
 * MCP 伺服器不在這裡（建好後在「MCP 伺服器」開）。按「建立」才存，建好切過去、停在它的個人檔案頁；
 * 名稱空白、同名時「建立」灰掉；建不了的原因在按鈕左邊；填過再離開先問（UI-35）
 */
export function NewProfileForm({ s, onBack }: { s: AppState; onBack: () => void }) {
  const [firstColor] = useState<AccentColor>(() => {
    const used = new Set(s.profiles.map((p) => p.color));
    return (ACCENT_COLORS.find((c) => !used.has(c.id)) ?? ACCENT_COLORS[0]).id;
  });
  const [firstModel] = useState<ModelChoice | null>(() => s.profile?.model ?? null);
  const [name, setName] = useState('');
  const [nick, setNick] = useState('');
  const [type, setType] = useState<ProfileType>('other');
  const [color, setColor] = useState<AccentColor>(firstColor);
  const [model, setModel] = useState<ModelChoice | null>(firstModel);
  const [folders, setFolders] = useState<string[]>([]);
  const saving = useErr();
  const rows = useRowErrs();
  const n = name.trim();
  const nameErr = n
    ? nameProblem(
        n,
        s.profiles.map((p) => p.name),
        '個人檔案',
      )
    : '';
  useEditing(
    !!n || !!nick.trim() || type !== 'other' || color !== firstColor || model !== firstModel || folders.length > 0,
    '新增個人檔案',
  );
  const create = () =>
    void saving.run(async () => {
      const id = await api.profiles.create({ name: n, nickname: nick.trim(), type, color, model, folders });
      await api.profiles.setCurrent(id);
      leaveNow(() => s.setView({ page: 'settings', cat: 'profile' }));
    });
  const addFolder = () =>
    void rows.run('add', async () => {
      const r = await api.folders.pick(folders);
      if (r.reason) throw new Error(r.reason);
      const picked = r.picked;
      if (picked) setFolders((f) => [...f, picked]);
    });

  return (
    <>
      <div className="group">
        <div className="gr">
          <Lbl err={nameErr}>名稱</Lbl>
          <input
            type="text"
            maxLength={NAME_MAX}
            placeholder="例如：私人"
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="gr">
          <Lbl note="新對話打招呼和助理稱呼你時用，可以不填">怎麼稱呼你</Lbl>
          <input
            type="text"
            maxLength={NAME_MAX}
            placeholder="例如：小明"
            value={nick}
            onChange={(e) => setNick(e.target.value)}
          />
        </div>
        <div className="gr">
          <Lbl>類型</Lbl>
          <Seg label="類型" value={type} items={PROFILE_TYPES} onPick={setType} />
        </div>
        <div className="gr">
          <Lbl>強調色</Lbl>
          <div className="swatches">
            {ACCENT_COLORS.map((c) => (
              <button
                key={c.id}
                aria-label={c.name}
                title={c.name}
                className={c.id === color ? 'on' : ''}
                style={{ background: c.fill }}
                onClick={() => setColor(c.id)}
              />
            ))}
          </div>
        </div>
      </div>
      <p className="gtitle">模型</p>
      <div className="group">
        {s.providers.length ? (
          <ModelRows
            s={s}
            catalog={s.catalog}
            value={model}
            err=""
            onChoose={async (choice) => {
              setModel(choice);
              return true;
            }}
          />
        ) : (
          <div className="gr">
            <span className="lbl val">還沒有 LLM 提供者，建好後在「LLM 提供者」新增</span>
          </div>
        )}
      </div>
      <p className="gtitle">授權資料夾</p>
      <p className="gnote">{PAGE_HINT.folders}可以不加，之後在「授權資料夾」加。</p>
      <FolderRows
        folders={folders.map((path) => ({ path }))}
        errOf={rows.of}
        onRemove={(f) => setFolders((list) => list.filter((x) => x !== f))}
        onAdd={addFolder}
      />
      <FormActions
        err={saving.err}
        busy={saving.busy}
        can={!!n && !nameErr}
        save="建立"
        busyText="建立中…"
        onCancel={() => leaveNow(onBack)}
        onSave={create}
      />
    </>
  );
}

/** 設定頁「一般」（10 §4.7、UI-03、UI-35）：改了就存；存不進去的原因在那一列下面，開關回到原本的位置 */
export function GeneralPage({ s }: { s: AppState }) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const rows = useRowErrs();
  useEffect(() => {
    void rows.run('info', async () => setInfo(await api.app.info()));
  }, []);
  const st = s.settings;
  if (!st) return null;
  const setSteps = (n: number) => void rows.run('steps', () => api.app.setMaxSteps(n));
  const looks: [Appearance, string][] = [
    ['system', '跟隨系統'],
    ['light', '淺色'],
    ['dark', '深色'],
  ];
  const os = info?.platform === 'darwin' ? 'macOS' : info?.platform === 'win32' ? 'Windows' : (info?.platform ?? '');
  return (
    <>
      <div className="group">
        <div className="gr">
          <Lbl err={rows.of('look')} note="跟隨系統時，Windows / macOS 切換深色模式會自動跟著換">
            外觀
          </Lbl>
          <Seg
            label="外觀"
            value={st.appearance}
            items={looks}
            onPick={(v) => void rows.run('look', () => api.app.setAppearance(v))}
          />
        </div>
      </div>
      <div className="group">
        <div className="gr">
          <Lbl
            err={rows.of('steps')}
            note={`每次回答最多呼叫幾次 LLM，${MAX_STEPS_RANGE[0]}～${MAX_STEPS_RANGE[1]}，預設 ${MAX_STEPS_DEFAULT}；下一則訊息生效`}
          >
            步數上限
          </Lbl>
          <div className="stepper">
            <button
              aria-label="減少"
              disabled={st.maxSteps <= MAX_STEPS_RANGE[0]}
              onClick={() => setSteps(st.maxSteps - 1)}
            >
              −
            </button>
            <span>{st.maxSteps}</span>
            <button
              aria-label="增加"
              disabled={st.maxSteps >= MAX_STEPS_RANGE[1]}
              onClick={() => setSteps(st.maxSteps + 1)}
            >
              ＋
            </button>
          </div>
        </div>
        <div className="gr">
          <Lbl err={rows.of('login')} note="開機後只出現在系統匣，不打開主視窗">
            開機自動啟動
          </Lbl>
          <Switch
            on={st.launchAtLogin}
            label="開機自動啟動"
            onChange={(on) => void rows.run('login', () => api.app.setLaunchAtLogin(on))}
          />
        </div>
      </div>
      <div className="group">
        <div className="gr">
          <Lbl err={rows.of('logs')} note="回報問題時使用；不含對話內容和 API Key">
            日誌
          </Lbl>
          <button className="btn sm" onClick={() => void rows.run('logs', () => api.app.openLogsFolder())}>
            打開日誌資料夾
          </button>
        </div>
      </div>
      <div className="group">
        <div className="gr">
          <Lbl err={rows.of('info')}>版本</Lbl>
          <span className="val">{info ? `${info.name} ${info.version}` : ''}</span>
        </div>
        <div className="gr">
          <span className="lbl">作業系統</span>
          <span className="val">{os}</span>
        </div>
      </div>
    </>
  );
}
