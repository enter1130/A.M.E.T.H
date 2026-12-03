// 設定頁「助理設定」裡的懸浮球造型（09 §22，mockup docs/private/設定-助理設定.html）：解開過造型才出現
// SkinPicker：「角色」一組最上面幾列（選造型 → 名字 → 角色設定），這個個人檔案用哪個造型（縮圖是真的小角色，用造型包的樣式畫）
// SkinPacks：下面另一組，造型資料夾（開啟、重新載入）、讀不進來的包（不屬於某個個人檔案）
import { useState } from 'react';
import type { BallSkin } from '@projecta/shared';
import { useBallSkinsView } from '../ballSkin';
import { api } from '../state';
import { Bot } from './Bot';

const WARN = (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M12 4 2.8 19.5h18.4z" />
    <path d="M12 10v4.2M12 17h.01" />
  </svg>
);

/** 有沒有懸浮球造型可以選：有解開的（或自己做的）造型才有 */
export function useHasBallSkins(): boolean {
  return (useBallSkinsView()?.skins.length ?? 0) > 0;
}

const errText = (e: unknown) => String((e as Error)?.message ?? e);

/** 這個個人檔案的懸浮球造型：點縮圖就換（名字是造型包裡寫的） */
export function SkinPicker() {
  const v = useBallSkinsView();
  const [err, setErr] = useState('');
  if (!v?.skins.length) return null;
  const pick = (id: BallSkin) => {
    if (id === v.current) return;
    setErr('');
    api.app.setBallSkin(id).catch((e: unknown) => setErr(errText(e)));
  };
  const tile = (id: BallSkin, label: string, own: boolean) => (
    <button
      key={id}
      className={'sk' + (v.current === id ? ' on' : '')}
      aria-pressed={v.current === id}
      title={own ? `${label}（自己做的）` : label}
      onClick={() => pick(id)}
    >
      <span className="pic">
        <span className="mini">
          <Bot show={id} />
        </span>
      </span>
      <span className="nm">{label}</span>
    </button>
  );
  return (
    <>
      <div className="gr">
        <span className="lbl">
          懸浮球造型
          <small className={err ? 'err' : undefined}>{err || '點一下就換；解開的造型每個個人檔案都能選'}</small>
        </span>
      </div>
      <div className="skins">
        {tile('ball', '白球', false)}
        {v.skins.map((s) => tile(s.id, s.label, s.own))}
      </div>
    </>
  );
}

/** 造型包：造型資料夾、重新載入、讀不進來的包 */
export function SkinPacks() {
  const v = useBallSkinsView();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!v?.skins.length) return null;
  const run = (p: Promise<unknown>) => {
    setErr('');
    p.catch((e: unknown) => setErr(errText(e)));
  };
  return (
    <>
      <div className="ghd">造型包</div>
      <div className="group">
        <div className="gr">
          <span className="lbl">
            造型資料夾<small className="path">{v.folder}</small>
          </span>
          <button className="btn" onClick={() => run(api.app.openSkinsFolder())}>
            開啟資料夾
          </button>
          <button
            className="btn"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              run(api.app.reloadSkins().finally(() => setBusy(false)));
            }}
          >
            重新載入
          </button>
        </div>
        {v.problems.map((p) => (
          <div key={p.pack + p.reason} className="prob">
            {WARN}
            <span className="lbl">
              {p.pack}
              <small>{p.reason}</small>
            </span>
            <span className="pill warn">讀不進來</span>
          </div>
        ))}
      </div>
      {err && <p className="hint err">{err}</p>}
    </>
  );
}
