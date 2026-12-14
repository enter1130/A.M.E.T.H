// 單選清單（2026-12-08，使用者選 mockup A）：選項直接列出來，點一下就選好，選中的藍字、右邊打勾。
// 「需要你回答」的卡（MCP 伺服器的表單）用；選項 4 個以內才用（CHOICE_LIST_MAX），多的照舊用下拉選單。
import { useId } from 'react';
import { IcCheck } from './icons';

/** 選項幾個以內排成清單 */
export const CHOICE_LIST_MAX = 4;

export function ChoiceList(props: {
  label: string;
  options: { value: string; label: string }[];
  value: string;
  onChange: (v: string) => void;
}) {
  const name = useId();
  return (
    <div className="choice" role="radiogroup" aria-label={props.label}>
      {props.options.map((o) => (
        <label key={o.value} className={props.value === o.value ? 'on' : undefined}>
          <input type="radio" name={name} checked={props.value === o.value} onChange={() => props.onChange(o.value)} />
          <span>{o.label}</span>
          <IcCheck />
        </label>
      ))}
    </div>
  );
}
