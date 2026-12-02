// 個人檔案（10 §3、§4.1、§5）和一般設定（10 §4.7）；外觀見 UI-03
import { useEffect, useRef, useState } from 'react';
import {
  ACCENT_COLORS,
  MAX_STEPS_RANGE,
  PROFILE_NAME_MAX,
  PROFILE_TYPES,
  type AccentColor,
  type AppInfo,
  type Appearance,
  type ProfileSummary,
} from '@projecta/shared';
import { api, type AppState } from '../state';

export const colorOf = (c?: AccentColor) => ACCENT_COLORS.find((x) => x.id === c) ?? ACCENT_COLORS[0];
export const typeLabel = (t?: string) => PROFILE_TYPES.find(([v]) => v === t)?.[1] ?? '其他';

/** 強調色套到整個畫面（UI-03）：有白字的填色用較深的色；文字連結在深色模式用較亮的色 */
export function useAccent(color?: AccentColor) {
  useEffect(() => {
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const c = colorOf(color);
      const text = mq.matches ? c.dark : c.fill;
      const r = document.documentElement.style;
      r.setProperty('--accent', text);
      r.setProperty('--accent-fill', c.fill);
      r.setProperty('--accent-hover', c.fill);
      r.setProperty('--accent-soft', `color-mix(in srgb, ${text} 12%, transparent)`);
      r.setProperty('--focus', `color-mix(in srgb, ${text} 45%, transparent)`);
    };
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, [color]);
}

/** 新增個人檔案（10 §3）：名稱「新的個人檔案」（重複就加數字）、類型其他、還沒用過的顏色；切過去並打開個人檔案頁改名 */
export async function createProfile(s: AppState) {
  const names = new Set(s.profiles.map((p) => p.name));
  let name = '新的個人檔案';
  for (let i = 2; names.has(name); i++) name = `新的個人檔案 ${i}`;
  const used = new Set(s.profiles.map((p) => p.color));
  const color = (ACCENT_COLORS.find((c) => !used.has(c.id)) ?? ACCENT_COLORS[0]).id;
  const id = await api.profiles.create({ name, type: 'other', color });
  await api.profiles.setCurrent(id);
  s.setView({ page: 'settings', cat: 'profile', edit: 'new' });
}

/** 側欄最上面的個人檔案選單（UI-04）：打勾的是目前的；點一下切換；新增、管理 */
export function ProfileMenu({ s, open, onClose }: { s: AppState; open: boolean; onClose: () => void }) {
  const go = async (p: ProfileSummary) => {
    onClose();
    if (p.id !== s.profile?.id) await api.profiles.setCurrent(p.id).catch(() => {});
  };
  return (
    <div className={'menu pmenu' + (open ? ' on' : '')} role="menu">
      {s.profiles.map((p) => (
        <div
          key={p.id}
          className="mi"
          role="menuitemradio"
          aria-checked={p.id === s.profile?.id}
          onClick={() => void go(p)}
        >
          <svg
            className={'ck' + (p.id === s.profile?.id ? '' : ' no')}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.6"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M5 12.5l4.5 4.5L19 7.5" />
          </svg>
          <span className="av" style={{ background: colorOf(p.color).fill, width: 18, height: 18, fontSize: 10 }}>
            {p.name.slice(0, 1)}
          </span>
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
          onClose();
          void createProfile(s);
        }}
      >
        <span className="ck no" />
        新增個人檔案…
      </div>
      <div
        className="mi"
        role="menuitem"
        onClick={() => {
          onClose();
          s.setView({ page: 'settings', cat: 'profile' });
        }}
      >
        <span className="ck no" />
        管理個人檔案…
      </div>
    </div>
  );
}

/** 設定頁「個人檔案」（10 §4.1、UI-03） */
export function ProfilePage({ s, fresh }: { s: AppState; fresh: boolean }) {
  const p = s.profile;
  const [name, setName] = useState(p?.name ?? '');
  const [nick, setNick] = useState(p?.nickname ?? '');
  const [askDel, setAskDel] = useState(false);
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);

  // 換個人檔案時重新帶入；剛新增的：名稱欄全選，直接改名
  useEffect(() => {
    setName(p?.name ?? '');
    setNick(p?.nickname ?? '');
    if (fresh) {
      nameRef.current?.focus();
      nameRef.current?.select();
    }
  }, [p?.id]);

  if (!p) return null;
  const n = name.trim();
  const nameErr = !n
    ? '名稱不能空白'
    : s.profiles.some((x) => x.id !== p.id && x.name === n)
      ? `已經有叫「${n}」的個人檔案`
      : '';
  const save = (u: Parameters<typeof api.profiles.update>[0]) =>
    api.profiles
      .update(u)
      .then(s.refreshConfig)
      .catch(() => {});
  const only = s.profiles.length <= 1;
  const color = colorOf(p.color);

  return (
    <>
      <div className="group">
        <div className="gr phead">
          <span className="av" style={{ background: color.fill }}>
            {p.name.slice(0, 1)}
          </span>
          <span className="lbl">
            <b>{p.name}</b>
            <small>{typeLabel(p.type)} · 個人檔案</small>
          </span>
        </div>
      </div>
      <div className="group">
        <div className="gr">
          <span className="lbl">
            名稱
            <small className="err">{nameErr}</small>
          </span>
          <input
            ref={nameRef}
            type="text"
            maxLength={PROFILE_NAME_MAX}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              // 合格就馬上套用（側欄、頭像一起換）；不合格時紅字說明，不套用
              const v = e.target.value.trim();
              if (v && v !== p.name && !s.profiles.some((x) => x.id !== p.id && x.name === v))
                void save({ id: p.id, name: v });
            }}
          />
        </div>
        <div className="gr">
          <span className="lbl">
            怎麼稱呼你<small>新對話打招呼和助理稱呼你時用，可以不填</small>
          </span>
          <input
            type="text"
            maxLength={PROFILE_NAME_MAX}
            placeholder="例如：小明"
            value={nick}
            onChange={(e) => setNick(e.target.value)}
            onBlur={() => nick.trim() !== p.nickname && void save({ id: p.id, nickname: nick.trim() })}
          />
        </div>
        <div className="gr">
          <span className="lbl">類型</span>
          <div className="seg">
            {PROFILE_TYPES.map(([v, t]) => (
              <button key={v} className={v === p.type ? 'on' : ''} onClick={() => void save({ id: p.id, type: v })}>
                {t}
              </button>
            ))}
          </div>
        </div>
        <div className="gr">
          <span className="lbl">強調色</span>
          <div className="swatches">
            {ACCENT_COLORS.map((c) => (
              <button
                key={c.id}
                aria-label={c.name}
                title={c.name}
                className={c.id === p.color ? 'on' : ''}
                style={{ background: c.fill }}
                onClick={() => void save({ id: p.id, color: c.id })}
              />
            ))}
          </div>
        </div>
      </div>
      <div className="group">
        {only ? (
          <div className="gr danger off">
            <span className="lbl">
              刪除個人檔案…<small>至少要保留一個個人檔案</small>
            </span>
          </div>
        ) : (
          <div className="gr danger" onClick={() => setAskDel(true)}>
            刪除個人檔案…
          </div>
        )}
      </div>
      <div className={'alert-bg' + (askDel ? ' on' : '')} onKeyDown={(e) => e.key === 'Escape' && setAskDel(false)}>
        <div className="alert" role="alertdialog">
          <b>刪除「{p.name}」？</b>
          <p>對話、記憶和設定都會刪除，無法復原。</p>
          <div className="row">
            <button autoFocus onClick={() => setAskDel(false)}>
              取消
            </button>
            <button
              className="del"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const ok = await api.profiles.delete(p.id).then(
                  () => true,
                  () => false,
                );
                setBusy(false);
                setAskDel(false);
                // 刪掉後回到對話：換成剩下的個人檔案上次開著的對話（Main 已經切好）
                if (ok) s.setView({ page: 'chat' });
              }}
            >
              刪除
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

/** 設定頁「一般」（10 §4.7、UI-03） */
/** 助理的名字（10 §4.7）：跟「怎麼稱呼你」一樣，離開輸入框就存；下一則訊息生效 */
function AssistantName({ s }: { s: AppState }) {
  const saved = s.settings?.assistantName ?? '';
  const [name, setName] = useState(saved);
  useEffect(() => setName(saved), [saved]);
  return (
    <input
      type="text"
      aria-label="助理的名字"
      maxLength={PROFILE_NAME_MAX}
      placeholder="例如：小球"
      value={name}
      onChange={(e) => setName(e.target.value)}
      onBlur={() =>
        name.trim() !== saved &&
        void api.app
          .setAssistantName(name.trim())
          .then(s.refreshConfig)
          .catch(() => {})
      }
    />
  );
}

export function GeneralPage({ s }: { s: AppState }) {
  const [info, setInfo] = useState<AppInfo | null>(null);
  useEffect(() => {
    api.app.info().then(setInfo, () => {});
  }, []);
  const st = s.settings;
  if (!st) return null;
  const setSteps = (n: number) =>
    api.app
      .setMaxSteps(n)
      .then(s.refreshConfig)
      .catch(() => {});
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
          <span className="lbl">
            外觀<small>跟隨系統時，Windows / macOS 切換深色模式會自動跟著換</small>
          </span>
          <div className="seg">
            {looks.map(([v, t]) => (
              <button
                key={v}
                className={st.appearance === v ? 'on' : ''}
                onClick={() =>
                  void api.app
                    .setAppearance(v)
                    .then(s.refreshConfig)
                    .catch(() => {})
                }
              >
                {t}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="group">
        <div className="gr">
          <span className="lbl">
            助理的名字<small>助理介紹自己時用；所有個人檔案共用，可以不填</small>
          </span>
          <AssistantName s={s} />
        </div>
        <div className="gr">
          <span className="lbl">
            步數上限<small>每次回答最多呼叫幾次 LLM，5～50，預設 20；下一則訊息生效</small>
          </span>
          <div className="stepper">
            <button
              aria-label="減少"
              disabled={st.maxSteps <= MAX_STEPS_RANGE[0]}
              onClick={() => void setSteps(st.maxSteps - 1)}
            >
              −
            </button>
            <span>{st.maxSteps}</span>
            <button
              aria-label="增加"
              disabled={st.maxSteps >= MAX_STEPS_RANGE[1]}
              onClick={() => void setSteps(st.maxSteps + 1)}
            >
              ＋
            </button>
          </div>
        </div>
        <div className="gr">
          <span className="lbl">
            開機自動啟動<small>關掉視窗後 App 會留在系統匣，任務照常通知</small>
          </span>
          <button
            className={'switch' + (st.launchAtLogin ? ' on' : '')}
            aria-label="開機自動啟動"
            aria-pressed={st.launchAtLogin}
            onClick={() =>
              void api.app
                .setLaunchAtLogin(!st.launchAtLogin)
                .then(s.refreshConfig)
                .catch(() => {})
            }
          />
        </div>
      </div>
      <div className="group">
        <div className="gr">
          <span className="lbl">
            日誌<small>回報問題時使用；不含對話內容和 API Key</small>
          </span>
          <button className="btn sm" onClick={() => void api.app.openLogsFolder()}>
            打開日誌資料夾
          </button>
        </div>
      </div>
      <div className="group">
        <div className="gr">
          <span className="lbl">版本</span>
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
