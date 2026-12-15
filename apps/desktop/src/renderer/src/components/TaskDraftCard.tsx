// 對話中建立任務的確認卡（09 §19 步驟 4、10 §8、UI-06「建立任務」）：藍色標籤「建立任務」，內容用跟設定頁同一個表單（TaskForm），
// 都可以改；按「建立」把改好的內容回覆給助理，由工具經 Main 存（09 §21 決定 ③）；主視窗和懸浮球小面板共用（Steps 裡用）
// 點進 MCP 伺服器選工具時（UI-22），卡片裡只放那個伺服器的工具清單
// edit：對話中修改任務（09 §29、UI-06「修改任務」）：同一張卡，args 是 { draft, before }，改過的欄位標出原本的值，按「儲存變更」
import { useState } from 'react';
import type { TaskDraft } from '@projecta/shared';
import { useTaskForm } from './TaskForm';

export function TaskDraftCard(props: {
  args: unknown;
  edit?: boolean;
  onDone: (decision: 'allow' | 'deny', content?: TaskDraft) => void;
}) {
  // 確認機制送來的是工具轉好的任務內容（tools 的 draftFromArgs / mergeTaskEdit；即時的、App 重開還原的都一樣）
  const a = (props.args ?? {}) as Partial<TaskDraft> & { draft?: Partial<TaskDraft>; before?: Partial<TaskDraft> };
  const title = props.edit ? '修改任務' : '建立任務';
  const form = useTaskForm(props.edit ? (a.draft ?? {}) : a, title, props.edit ? a.before : undefined);
  const [busy, setBusy] = useState(false);

  const create = () => {
    setBusy(true);
    props.onDone('allow', form.draft());
  };

  // 點進了 MCP 伺服器（UI-22）：卡片裡換成那個伺服器的工具清單，左上返回「建立任務」
  if (form.sub) return <div className="card skdraft tkdraft">{form.el}</div>;

  return (
    <div className="card skdraft tkdraft">
      <span className="k info">{title}</span>
      <b>{props.edit ? '確認要修改的任務，可以直接改' : '確認要建立的任務，可以直接改'}</b>
      {form.el}
      {form.problem && <p className="warnt">{form.problem}</p>}
      <div className="acts">
        <button className="btn txt" disabled={busy} onClick={() => props.onDone('deny')}>
          取消
        </button>
        <button className="btn pri" disabled={busy || !!form.problem} onClick={create}>
          {props.edit ? '儲存變更' : '建立'}
        </button>
      </div>
    </div>
  );
}
