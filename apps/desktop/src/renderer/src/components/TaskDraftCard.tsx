// 對話中建立任務的確認卡（09 §19 步驟 4、10 §8、UI-06「建立任務」）：藍色標籤「建立任務」，內容用跟設定頁同一個表單（TaskForm），
// 都可以改；按「建立」把改好的內容回覆給助理，由工具經 Main 存（09 §21 決定 ③）；主視窗和懸浮球小面板共用（Steps 裡用），
// 兩邊開著同一張卡時改的是同一份（欄位放在 Main，cardDraft.ts）
// 點進 MCP 伺服器選工具時（UI-22），卡片裡只放那個伺服器的工具清單
// 按了之後存不了（Main 擋下來，例如時間已經過了）：卡片帶著改過的內容再出現，problem 是原因（UI-31）
// edit：對話中修改任務（09 §29、UI-06「修改任務」）：同一張卡，args 是 { draft, before }，改過的欄位標出原本的值，按「儲存變更」
import { taskSkillId, type TaskDraft } from '@projecta/shared';
import { useCardDraft } from './cardDraft';
import { CardNote, useProblem, useReply, type Respond } from './cardReply';
import { useTaskForm } from './TaskForm';

export function TaskDraftCard(props: {
  toolCallId: string;
  args: unknown;
  edit?: boolean;
  /** 標題下面的說明：這次讀過外部內容（UI-33） */
  note?: string;
  /** 上一次按了之後存不了的原因 */
  problem?: string;
  onRespond: Respond;
}) {
  // 確認機制送來的是工具轉好的任務內容（tools 的 draftFromArgs / mergeTaskEdit；即時的、App 重開還原的都一樣）
  const a = (props.args ?? {}) as Partial<TaskDraft> & { draft?: Partial<TaskDraft>; before?: Partial<TaskDraft> };
  const title = props.edit ? '修改任務' : '建立任務';
  const card = useCardDraft(props.toolCallId);
  const form = useTaskForm(
    props.edit ? (a.draft ?? {}) : a,
    title,
    props.edit ? a.before : undefined,
    props.edit ? taskSkillId(a.before) : undefined,
    card,
  );
  const reply = useReply(props.onRespond);
  const draft: TaskDraft = form.draft();
  const rejected = useProblem(props.problem, draft);

  // 點進了 MCP 伺服器（UI-22）：卡片裡換成那個伺服器的工具清單，左上返回「建立任務」
  if (form.sub) return <div className="card dcard">{form.el}</div>;

  return (
    <div className="card dcard">
      <span className="k info">{title}</span>
      <b>{props.edit ? '確認要修改的任務，可以直接改' : '確認要建立的任務，可以直接改'}</b>
      {props.note && <p>{props.note}</p>}
      {form.el}
      {/* 填的不對：紅字在那一欄下面（表單自己顯示，UI-35），這裡只放送不出去、存不了的原因 */}
      <CardNote text={reply.err || card.err || rejected} />
      <div className="acts">
        <button className="btn txt" disabled={reply.busy} onClick={() => void reply.send('deny')}>
          取消
        </button>
        <button
          className="btn pri"
          disabled={reply.busy || !!form.problem}
          onClick={() => void reply.send('allow', draft)}
        >
          {props.edit ? '儲存變更' : '建立'}
        </button>
      </div>
    </div>
  );
}
