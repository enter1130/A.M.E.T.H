// 設定頁共用的小元件（UI-03 的 Apple 風格）：每頁最上面的標題、一列的標籤、表單的按鈕列、清單讀不到、字數、開關、分段控制、個人檔案的頭像
// 錯誤放哪裡照 UI-35 的規則表：一列的錯誤在那一列的標籤下面（Lbl）；按「儲存」沒成功在按鈕左邊（FormActions）
import type { CSSProperties, ReactNode } from 'react';
import { ACCENT_COLORS, zhJoin, type AccentColor } from '@projecta/shared';
import { IcBack } from './icons';

/** 伺服器、提供者、Skill 這類所有個人檔案一起用的設定頁的說明 */
export const SHARED = '所有個人檔案共用。';

/** 設定頁每一頁標題下面的說明：全部放這裡（全面檢查 03-45：原本一半在 Settings、任務和 Skill 各自寫） */
export const PAGE_HINT = {
  profile: '這個個人檔案的名稱、稱呼、類型和強調色。',
  newProfile: 'MCP 伺服器、記憶和對話是空的；MCP 建好後在「MCP 伺服器」開。',
  model: '這個個人檔案的助理：用哪個模型、叫什麼、怎麼說話',
  folders: '助理可以讀寫這裡列出的資料夾，包含子資料夾。',
  mcp: '外部工具。伺服器所有個人檔案共用，開關只影響目前的個人檔案。',
  skills: '可以重複使用的做法。所有個人檔案共用，開關只影響目前的個人檔案。',
  memory: '助理在對話中記住的事，這個個人檔案的所有對話共用。',
  tasks: '時間到自動執行，或在輸入欄打 / 選來執行。在對話中說「每週五下午 4 點整理週報」也能新增。',
  providers: 'API Key 和連線，所有個人檔案共用。',
  general: SHARED,
};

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

/** 一列左邊的標籤：下面一行小字，有錯誤時是紅字的原因（取代說明）、要注意的是橘字（UI-36），沒有就是灰字的說明 */
export function Lbl(p: { children: ReactNode; note?: ReactNode; err?: string; warn?: string }) {
  return (
    <span className="lbl">
      {p.children}
      {p.err ? (
        <small className="err">{p.err}</small>
      ) : p.warn ? (
        <small className="warnt">{p.warn}</small>
      ) : p.note ? (
        <small>{p.note}</small>
      ) : null}
    </span>
  );
}

/**
 * 表單最下面一列（UI-26、UI-35）：最左邊紅字的刪除；存不進去的原因緊貼在「取消」左邊；「取消」「儲存」。
 * 儲存中按鈕灰掉、寫「儲存中…」，不能連按；can：填的內容可以存（不行時欄位下面有紅字）
 */
export function FormActions(p: {
  del?: { label: string; onClick: () => void };
  err: string;
  busy: boolean;
  can: boolean;
  save?: string;
  /** 做到一半時按鈕上的字（沒給就是按鈕的字加「中…」：新增中…、儲存中…） */
  busyText?: string;
  onCancel: () => void;
  onSave: () => void;
}) {
  const save = p.save ?? '儲存';
  return (
    <div className="frm">
      {p.del && (
        <button className="btn txt del" onClick={p.del.onClick}>
          {p.del.label}
        </button>
      )}
      {p.err && <span className="ferr">{p.err}</span>}
      <button className="btn" onClick={p.onCancel}>
        取消
      </button>
      <button className="btn pri" disabled={!p.can || p.busy} onClick={p.onSave}>
        {p.busy ? (p.busyText ?? `${save}中…`) : save}
      </button>
    </div>
  );
}

/** 清單讀不到（UI-35 ④）：清單裡一列「讀不到 X」，原因在下面，右邊「重試」 */
export function LoadFailRow(p: { what: string; err: string; onRetry: () => void }) {
  return (
    <div className="gr">
      <Lbl err={p.err}>{zhJoin('讀不到', p.what)}</Lbl>
      <button className="btn sm" onClick={p.onRetry}>
        重試
      </button>
    </div>
  );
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
  /** 空字串：一個都沒選（例如工具權限各不相同時的「全部」） */
  value: T | '';
  items: readonly (readonly [T, string, boolean?])[];
  onPick: (v: T) => void;
  /** 小的（清單的列裡用，例如 MCP 工具權限） */
  small?: boolean;
}) {
  return (
    <div className={'seg' + (p.small ? ' sm' : '')} role="group" aria-label={p.label}>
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

/**
 * 文字區下面那一行（Skill 表單、角色設定、長期記憶）：左邊說明、右邊「字數 / 上限」；快到上限變橘色。
 * 文字區有 maxLength 打不下去；匯入的、助理寫的可能已經超過，超過變紅色（存的時候 Main 會擋）
 */
export function Count({ n, max, children }: { n: number; max: number; children?: ReactNode }) {
  const state = n > max ? ' over' : max - n <= max * 0.05 ? ' near' : '';
  return (
    <div className={'cnt' + state}>
      {children}
      <span>
        {n.toLocaleString()} / {max.toLocaleString()}
        {n > max && `，超過 ${(n - max).toLocaleString()} 字`}
      </span>
    </div>
  );
}
