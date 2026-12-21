// 編輯到一半離開先問（UI-35 ⑤）：改過沒存的表單登記在這裡；換頁（設定頁左邊的分類、返回、Main 要換頁）都經過 leave()，
// 有改過沒存的就先問「要放棄沒儲存的變更嗎？」，按「放棄」才換；沒改過不問。按「取消」是自己要丟掉，不問
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { Confirm } from './Alert';

/** 現在改過沒存的表單（同時只會有一個）：owner 分辨是誰登記的 */
let editing: { title: string; owner: object } | null = null;
/** 等使用者回答的換頁 */
let pending: { title: string; go: () => void } | null = null;
const subs = new Set<() => void>();
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => void subs.delete(f);
};
const setPending = (p: typeof pending) => {
  pending = p;
  for (const f of subs) f();
};

/** 表單登記「改過沒存」：dirty 變回 false、或表單關掉時自動取消登記。title：視窗裡「「每週報告」改過的內容還沒儲存。」 */
export function useEditing(dirty: boolean, title: string) {
  const owner = useRef({}).current;
  useEffect(() => {
    if (!dirty) return;
    editing = { title, owner };
    return () => {
      if (editing?.owner === owner) editing = null;
    };
  }, [dirty, title, owner]);
}

/** 有改過沒存的表單嗎（Main 要在背後換個人檔案時，先叫出主視窗再問） */
export const isEditing = (): boolean => editing !== null;

/** 換頁：有改過沒存的先問，按「放棄」才換 */
export function leave(go: () => void) {
  if (!editing) return go();
  setPending({ title: editing.title, go });
}

/** 做完了（存好、刪掉、按「取消」）才換頁：改過的內容已經處理了，不問 */
export function leaveNow(go: () => void) {
  editing = null;
  go();
}

/** 主視窗放一個：問「要放棄沒儲存的變更嗎？」 */
export function LeaveAsk() {
  const p = useSyncExternalStore(subscribe, () => pending);
  return (
    <Confirm
      open={!!p}
      onClose={() => setPending(null)}
      title="要放棄沒儲存的變更嗎？"
      text={`「${p?.title ?? ''}」改過的內容還沒儲存。`}
      cancel="繼續編輯"
      action="放棄"
      onConfirm={() => {
        editing = null;
        p?.go();
      }}
    />
  );
}
