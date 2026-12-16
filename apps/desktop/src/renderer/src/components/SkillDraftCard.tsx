// 從對話存成 Skill 的確認卡（09 §17 步驟 6、10 §8、UI-26）：藍色標籤「新增 Skill」，內容是 Skill 的表單（SkillForm，跟設定頁共用），都可以改
// 按「儲存」把改好的內容回覆給助理，由工具經 Main 存、在這次回答的個人檔案啟用（09 §21 決定 ③）；存不了由助理回報原因
// 需要的 MCP 伺服器：這段對話用過的、助理說做法要用到的預先選好，可以改（07 §5.9 ⑤、UI-11、技術驗證 58）。主視窗和懸浮球小面板共用（Steps 裡用）
// 沒有參考檔（存好後到設定頁加）；字數上限跟設定頁一樣（SKILL_LIMITS），超過時 Main 存檔會擋，由助理回報
import { useState } from 'react';
import type { SkillDraft } from '@projecta/shared';
import { useSkillForm } from './SkillForm';
import { mcpServersUsed } from './toolText';

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function SkillDraftCard(props: {
  args: unknown;
  /** 這段對話用過的工具名稱（找出用過哪些 MCP 伺服器） */
  usedTools: readonly string[];
  onDone: (decision: 'allow' | 'deny', content?: SkillDraft) => void;
}) {
  const a = (props.args ?? {}) as Record<string, unknown>;
  const form = useSkillForm({
    name: str(a.name),
    description: str(a.description),
    instructions: str(a.instructions),
    // 預先勾：這段對話用過的，加上助理說做法要用到的工具（skill_create 的 mcpTools，技術驗證 58）
    mcp: mcpServersUsed([...props.usedTools, ...(Array.isArray(a.mcpTools) ? a.mcpTools.map(String) : [])]),
  });
  const [busy, setBusy] = useState(false);

  const save = () => {
    setBusy(true);
    props.onDone('allow', { ...form.fields, references: [] });
  };

  return (
    <div className="card dcard">
      <span className="k info">新增 Skill</span>
      <b>確認要存的內容，可以直接改</b>
      {form.el}
      <div className="acts">
        <button className="btn txt" disabled={busy} onClick={() => props.onDone('deny')}>
          取消
        </button>
        <button className="btn pri" disabled={busy} onClick={save}>
          儲存
        </button>
      </div>
    </div>
  );
}
