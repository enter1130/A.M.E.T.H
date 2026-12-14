// 設定頁共用的小元件（UI-03 的 Apple 風格）：每頁最上面的標題、開關、分段控制、個人檔案的頭像
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react';
import { ACCENT_COLORS, type AccentColor } from '@projecta/shared';
import { IcBack } from './icons';

/** 伺服器、提供者、Skill 這類所有個人檔案一起用的設定頁的說明 */
export const SHARED = '所有個人檔案共用。';

/** 設定頁每一頁最上面：返回（回到哪裡）、標題、灰字說明 */
export function PageHead(p: { back: string; onBack: () => void; title: ReactNode; hint: ReactNode }) {
  return (
    <>
      <button className="back" onClick={p.onBack}>
        <IcBack />
        {p.back}
      </button>
      <h3>{p.title}</h3>
      <p className="hint">{p.hint}</p>
    </>
  );
}

/** 個人檔案的強調色（沒設定或找不到就用第一個） */
export const colorOf = (c?: AccentColor) => ACCENT_COLORS.find((x) => x.id === c) ?? ACCENT_COLORS[0];

/** 存好後的「已儲存」：出現 1.6 秒就消失（角色設定、上下文長度、長期記憶） */
export function useSaved(): [boolean, (on: boolean) => void] {
  const [ok, setOk] = useState(false);
  useEffect(() => {
    if (!ok) return;
    const t = setTimeout(() => setOk(false), 1600);
    return () => clearTimeout(t);
  }, [ok]);
  return [ok, setOk];
}

/** 開關：點一下切換；放在可以點的列上時不會觸發那一列 */
export function Switch(p: {
  on: boolean;
  label: string;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  title?: string;
}) {
  return (
    <button
      type="button"
      className={'switch' + (p.on ? ' on' : '')}
      aria-label={p.label}
      aria-pressed={p.on}
      disabled={p.disabled}
      title={p.title}
      onClick={(e) => {
        e.stopPropagation();
        p.onChange(!p.on);
      }}
    />
  );
}

/** 分段控制：[值, 顯示文字, 停用] */
export function Seg<T extends string>(p: {
  label: string;
  value: T;
  items: readonly (readonly [T, string, boolean?])[];
  onPick: (v: T) => void;
}) {
  return (
    <div className="seg" role="group" aria-label={p.label}>
      {p.items.map(([k, l, off]) => (
        <button
          key={k}
          type="button"
          disabled={off}
          className={p.value === k ? 'on' : ''}
          aria-pressed={p.value === k}
          onClick={() => p.onPick(k)}
        >
          {l}
        </button>
      ))}
    </div>
  );
}

/** 個人檔案的頭像：強調色的圓＋名稱第一個字；small：選單裡的小頭像 */
export function Avatar(p: { name?: string | undefined; color?: AccentColor | undefined; small?: boolean }) {
  const style: CSSProperties = { background: colorOf(p.color).fill };
  if (p.small) Object.assign(style, { width: 18, height: 18, fontSize: 10 });
  return (
    <span className="av" style={style}>
      {(p.name || '我').slice(0, 1)}
    </span>
  );
}
