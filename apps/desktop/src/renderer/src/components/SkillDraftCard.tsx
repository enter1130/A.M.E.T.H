// 從對話存成 Skill 的確認卡（09 §17 步驟 6、10 §8、UI-26）：藍色標籤「新增 Skill」，內容是 Skill 的表單（SkillForm，跟設定頁共用），都可以改
// edit：對話中修改 Skill（UI-42）：同一張卡，標籤「修改 Skill」，args 多了 before（原本的）和 id；改過的欄位標出原本的值，按「儲存變更」
// 按「儲存」把改好的內容回覆給助理，由工具經 Main 存、在這次回答的個人檔案啟用（09 §21 決定 ③）；
// 存不了（Main 擋下來，例如字數超過）：卡片帶著改過的內容再出現，problem 是原因（UI-31）
// 需要的 MCP 伺服器：這段對話用過的、助理說做法要用到的預先選好，可以改（07 §5.9 ⑤、UI-11、技術驗證 58）。主視窗和懸浮球小面板共用（Steps 裡用），
// 兩邊開著同一張卡時改的是同一份（欄位放在 Main，cardDraft.ts）
// 沒有參考檔（存好後到設定頁加）；字數上限跟設定頁一樣（SKILL_LIMITS），超過時 Main 存檔會擋
// 填的不對（例如同名）：紅字在那一欄下面、「儲存」灰掉（表單自己顯示，UI-35）
import type { SkillDraft, SkillMcpNeed } from '@projecta/shared';
import { useCardDraft } from './cardDraft';
import { CardNote, useProblem, useReply, type Respond } from './cardReply';
import { useSkillForm } from './SkillForm';
import { mcpServersUsed } from './toolText';

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function SkillDraftCard(props: {
  toolCallId: string;
  args: unknown;
  /** 這段對話用過的工具名稱（找出用過哪些 MCP 伺服器） */
  usedTools: readonly string[];
  /** 修改 Skill 的卡（UI-42） */
  edit?: boolean;
  /** 標題下面的說明：這次讀過外部內容（UI-33） */
  note?: string;
  /** 上一次按了之後存不了的原因 */
  problem?: string;
  onRespond: Respond;
}) {
  const a = (props.args ?? {}) as Record<string, unknown>;
  const b = (a.before ?? {}) as Record<string, unknown>;
  const card = useCardDraft(props.toolCallId);
  const form = useSkillForm(
    {
      name: str(a.name),
      description: str(a.description),
      instructions: str(a.instructions),
      // 存不了再出現的卡帶著你上次勾的；第一次預先勾這段對話用過的，加上助理說做法要用到的工具（skill_create 的 mcpTools，技術驗證 58）
      mcp: Array.isArray(a.mcp)
        ? (a.mcp as SkillMcpNeed[])
        : mcpServersUsed([...props.usedTools, ...(Array.isArray(a.mcpTools) ? a.mcpTools.map(String) : [])]),
    },
    props.edit
      ? {
          id: str(a.id),
          before: { name: str(b.name), description: str(b.description), instructions: str(b.instructions) },
          card,
        }
      : { card },
  );
  const reply = useReply(props.onRespond);
  const draft: SkillDraft = { ...form.fields, references: [] };
  const rejected = useProblem(props.problem, draft);

  return (
    <div className="card dcard">
      <span className="k info">{props.edit ? '修改 Skill' : '新增 Skill'}</span>
      <b>{props.edit ? '確認要改的地方，可以直接改' : '確認要存的內容，可以直接改'}</b>
      {props.note && <p>{props.note}</p>}
      {form.el}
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
          {props.edit ? '儲存變更' : '儲存'}
        </button>
      </div>
    </div>
  );
}
