// MCP 伺服器執行工具時要你填資料（技術驗證 45；例如 Google Gmail 寄信前要你確認）。所有 MCP 伺服器共用這張卡，不針對單一伺服器。
// 排法（2026-12-08 使用者選 mockup A）：橘色「需要你回答」、標題；伺服器的說明（原文，照 Markdown 顯示，跟回答同一個元件）放在
// 淡底的預覽框，太長時有高度上限、按「顯示全部」展開；下面照伺服器的表單列欄位（文字、數字、是否、單選），欄位樣子跟「新增 Skill」確認卡一樣，
// 選填的標「（選填）」（App 的寫法）；單選選項 4 個以內排成清單（選中的藍字、打勾），多的用下拉。
// 「拒絕」在左邊、紅色；「送出」必填的都填了、填的都合伺服器的條件才能按；不合的欄位下面一行紅字說哪裡不合（UI-31，
// 規則是 shared 的 readField，跟 Agent 轉答案時用的同一份）。沒有「一律允許」（每次都問）
import { useLayoutEffect, useRef, useState } from 'react';
import { readField, type ApprovalInput, type InputField } from '@projecta/shared';
import { useCardDraft } from './cardDraft';
import { CardNote, useReply, type Respond } from './cardReply';
import { Markdown } from './Markdown';
import { CHOICE_LIST_MAX, ChoiceList } from './ChoiceList';

type Value = string | boolean;

/** 欄位一開始的值：伺服器給的預設；單選只有一個選項時直接選好 */
function initial(f: InputField): Value {
  if (f.type === 'boolean') return typeof f.default === 'boolean' ? f.default : false;
  if (f.default !== undefined) return String(f.default);
  return f.options?.length === 1 ? f.options[0]!.value : '';
}

/** 文字欄位的輸入框種類（伺服器給的格式） */
const INPUT_TYPE: Record<string, string> = { email: 'email', uri: 'url', date: 'date', 'date-time': 'datetime-local' };

export function InputCard(props: { toolCallId: string; reason: string; input: ApprovalInput; onRespond: Respond }) {
  const { fields } = props.input;
  // 填的內容放在 Main：主視窗和小面板開著同一張卡時兩邊同一份（cardDraft.ts）
  const card = useCardDraft(props.toolCallId);
  const vals: Record<string, Value> = Object.fromEntries(
    fields.map((f) => [f.key, f.key in card.values ? (card.values[f.key] as Value) : initial(f)]),
  );
  const reply = useReply(props.onRespond);
  const set = (k: string, v: Value) => card.set(k, v);
  const reads = fields.map((f) => ({ f, r: readField(f, vals[f.key]) }));
  const blocked = reads.some(({ f, r }) => 'problem' in r || ('empty' in r && f.required));
  // 沒填的選填欄位不送；數字照字串送，Agent 照欄位型別轉
  const content = Object.fromEntries(Object.entries(vals).filter(([, v]) => v !== ''));
  return (
    <div className="card incard">
      <span className="k">需要你回答</span>
      <b>{props.reason}</b>
      {props.input.message && <Message text={props.input.message} />}
      {reads.map(({ f, r }) => (
        <Field
          key={f.key}
          f={f}
          v={vals[f.key] ?? ''}
          problem={'problem' in r ? r.problem : ''}
          onChange={(v) => set(f.key, v)}
        />
      ))}
      <CardNote text={reply.err || card.err} />
      <div className="acts">
        <button className="btn txt" disabled={reply.busy} onClick={() => void reply.send('deny')}>
          拒絕
        </button>
        <button className="btn pri" disabled={reply.busy || blocked} onClick={() => void reply.send('allow', content)}>
          送出
        </button>
      </div>
    </div>
  );
}

/** 伺服器的說明：預覽框有高度上限，超過才出現「顯示全部」 */
function Message({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (el && !open) setOver(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);
  return (
    <>
      <div ref={box} className={'msg' + (open ? ' open' : '')}>
        <Markdown text={text} />
      </div>
      {(over || open) && (
        <button className="more" onClick={() => setOpen(!open)}>
          {open ? '收起' : '顯示全部'}
        </button>
      )}
    </>
  );
}

function Field({
  f,
  v,
  problem,
  onChange,
}: {
  f: InputField;
  v: Value;
  problem: string;
  onChange: (v: Value) => void;
}) {
  const label = (
    <span className="lb">
      {f.title}
      {!f.required && '（選填）'}
    </span>
  );
  const desc = f.description && <span className="ds">{f.description}</span>;
  const bad = problem && <span className="ferr">{problem}</span>;
  if (f.type === 'boolean')
    return (
      <label className="infld chk">
        <input type="checkbox" checked={v === true} onChange={(e) => onChange(e.target.checked)} />
        <span>
          {f.title}
          {desc}
          {bad}
        </span>
      </label>
    );
  // 單選：選項少的排成清單（選中的藍字、打勾），多的用下拉選單
  if (f.options && f.options.length <= CHOICE_LIST_MAX)
    return (
      <div className="infld">
        {label}
        {desc}
        <ChoiceList label={f.title} options={f.options} value={String(v)} onChange={onChange} />
        {bad}
      </div>
    );
  return (
    <label className="infld">
      {label}
      {desc}
      {f.options ? (
        <select value={String(v)} onChange={(e) => onChange(e.target.value)}>
          <option value="">請選擇</option>
          {f.options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : (
        <input
          type={f.type === 'string' ? (INPUT_TYPE[f.format ?? ''] ?? 'text') : 'number'}
          className={f.type === 'string' ? undefined : 'num'}
          value={String(v)}
          {...(f.type === 'integer' ? { step: 1 } : {})}
          {...(f.minimum !== undefined ? { min: f.minimum } : {})}
          {...(f.maximum !== undefined ? { max: f.maximum } : {})}
          {...(f.maxLength !== undefined ? { maxLength: f.maxLength } : {})}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {bad}
    </label>
  );
}
