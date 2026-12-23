// 設定頁「助理設定」裡的懸浮球造型（09 §22，mockup docs/private/設定-助理設定.html）：解開過造型才出現
// SkinPicker：「角色」一組最上面幾列（選造型 → 名字 → 角色設定），這個個人檔案用哪個造型（縮圖是真的小角色，用造型包的樣式畫）
// SkinPacks：下面另一組，造型資料夾（開啟、重新載入）、讀不進來的包（不屬於某個個人檔案）
import type { BallSkin } from '@projecta/shared';
import { useBallSkinsView } from '../ballSkin';
import { api } from '../state';
import { useErr } from './useErr';
import { Bot } from './Bot';
import { IcWarn } from './icons';
import { Lbl } from './controls';

/** 有沒有懸浮球造型可以選：有解開的（或自己做的）造型才有 */
export function useHasBallSkins(): boolean {
  return (useBallSkinsView()?.skins.length ?? 0) > 0;
}

/** 這個個人檔案的懸浮球造型：點縮圖就換（名字是造型包裡寫的） */
export function SkinPicker() {
  const v = useBallSkinsView();
  const { err, run } = useErr();
  if (!v?.skins.length) return null;
  const pick = (id: BallSkin) => {
    if (id === v.current) return;
    void run(() => api.app.setBallSkin(id));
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
        <Lbl err={err} note="點一下就換；解開的造型每個個人檔案都能選">
          懸浮球造型
        </Lbl>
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
  // 開啟、重新載入失敗：原因在「造型資料夾」那一列下面（UI-35）
  const { err, busy, run } = useErr();
  if (!v?.skins.length) return null;
  return (
    <>
      <div className="ghd">造型包</div>
      <div className="group">
        <div className="gr">
          <span className="lbl">
            造型資料夾
            {err ? <small className="err">{err}</small> : <small className="path">{v.folder}</small>}
          </span>
          {/* 列裡的按鈕跟設定頁其他列一樣用小的（全面檢查 03-40） */}
          <button className="btn sm" onClick={() => void run(() => api.app.openSkinsFolder())}>
            打開資料夾
          </button>
          <button className="btn sm" disabled={busy} onClick={() => void run(() => api.app.reloadSkins())}>
            重新載入
          </button>
        </div>
        {v.problems.map((p) => (
          <div key={p.pack + p.reason} className="prob">
            <IcWarn />
            <span className="lbl">
              {p.pack}
              <small>{p.reason}</small>
            </span>
            <span className="warnpill">讀不進來</span>
          </div>
        ))}
      </div>
    </>
  );
}
