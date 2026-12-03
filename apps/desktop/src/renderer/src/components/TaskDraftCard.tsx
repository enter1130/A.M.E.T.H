// 對話中建立任務的確認卡（09 §19 步驟 4、10 §8、UI-06「建立任務」）：藍色標籤「建立任務」，內容用跟設定頁同一個表單（TaskForm），
// 都可以改；按「建立」把改好的內容回覆給助理，由工具經 Main 存（09 §21 決定 ③）；主視窗和懸浮球小面板共用（Steps 裡用）
import { useState } from 'react';
import { draftFromArgs, type CreateTaskArgs, type TaskDraft } from '@projecta/shared';
import { useTaskForm } from './TaskForm';

export function TaskDraftCard(props: {
  args: unknown;
  onDone: (decision: 'allow' | 'deny', content?: TaskDraft) => void;
}) {
  // 確認機制送來的是轉好的任務內容；舊的（或直接拿到工具的原始參數）是攤平的 createTask 參數，也轉成任務內容
  const raw = (props.args ?? {}) as Record<string, unknown>;
  const init = (
    typeof raw.schedule === 'string' ? draftFromArgs(raw as unknown as CreateTaskArgs) : raw
  ) as Partial<TaskDraft>;
  const form = useTaskForm(init);
  const [busy, setBusy] = useState(false);

  const create = () => {
    setBusy(true);
    props.onDone('allow', form.draft());
  };

  return (
    <div className="card skdraft tkdraft">
      <span className="k info">建立任務</span>
      <b>確認要建立的任務，可以直接改</b>
      {form.el}
      <p>之後可以在設定的「任務」修改。</p>
      <div className="acts">
        <button className="btn" disabled={busy} onClick={() => props.onDone('deny')}>
          取消
        </button>
        <button className="btn pri" disabled={busy} onClick={create}>
          建立
        </button>
      </div>
    </div>
  );
}
