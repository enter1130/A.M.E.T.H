// 設定頁的「懸浮球造型」（09 §22，mockup docs/private/設定-懸浮球造型.html）：第一次解開後才出現
// 選造型（縮圖是真的小角色，用造型包的樣式畫）、造型資料夾（開啟、重新載入）、讀不進來的包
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

/** 側欄要不要有「懸浮球造型」：有解開的（或自己做的）造型才有 */
export function useHasBallSkins(): boolean {
  return (useBallSkinsView()?.skins.length ?? 0) > 0;
}

export function BallSkinsPage() {
  const v = useBallSkinsView();
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  if (!v) return null;
  const run = (p: Promise<unknown>) => {
    setErr('');
    p.catch((e: unknown) => setErr(String((e as Error)?.message ?? e)));
  };
  const pick = (id: BallSkin) => {
    if (id !== v.current) run(api.app.setBallSkin(id));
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
      <div className="ghd">造型</div>
      <div className="group">
        <div className="skins">
          {tile('ball', '白球', false)}
          {v.skins.map((s) => tile(s.id, s.label, s.own))}
        </div>
      </div>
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
