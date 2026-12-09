// 從對話存成 Skill 的確認卡（09 §17 步驟 6、10 §8、UI-06「存成 Skill」）：藍色標籤「新增 Skill」，名稱、什麼時候用、做法都可以改
// 按「儲存」把改好的內容回覆給助理，由工具經 Main 存、在這次回答的個人檔案啟用（09 §21 決定 ③）；存不了由助理回報原因
// 需要的 MCP 伺服器：這段對話用過的、助理說做法要用到的預先選好，可以改（07 §5.9 ⑤、UI-11、技術驗證 58）。主視窗和懸浮球小面板共用（Steps 裡用）
// 字數上限跟設定頁的編輯器一樣（SKILL_LIMITS，字數那一行共用 Skills.tsx 的 Count）；超過時 Main 存檔會擋，由助理回報
import { useEffect, useState } from 'react';
import { SKILL_LIMITS, type SkillDraft, type SkillMcpNeed } from '@projecta/shared';
import { api } from '../state';
import { McpNeedRows } from './McpNeeds';
import { Count } from './Skills';
import { mcpServersUsed } from './toolText';

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function SkillDraftCard(props: {
  args: unknown;
  /** 這段對話用過的工具名稱（找出用過哪些 MCP 伺服器） */
  usedTools: readonly string[];
  onDone: (decision: 'allow' | 'deny', content?: SkillDraft) => void;
}) {
  const a = (props.args ?? {}) as Record<string, unknown>;
  const [name, setName] = useState(str(a.name));
  const [description, setDescription] = useState(str(a.description));
  const [instructions, setInstructions] = useState(str(a.instructions));
  // 預先勾：這段對話用過的，加上助理說做法要用到的工具（skill_create 的 mcpTools，技術驗證 58）
  const [mcp, setMcp] = useState<SkillMcpNeed[]>(() =>
    mcpServersUsed([...props.usedTools, ...(Array.isArray(a.mcpTools) ? a.mcpTools.map(String) : [])]),
  );
  /** 一開始有沒有預先選好（說明文字照這個，使用者之後勾掉也不變） */
  const [preselected] = useState(() => mcp.length > 0);
  const [names, setNames] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api.skills.list().then(
      (l) => setNames(l.map((x) => x.name)),
      () => {},
    );
  }, []);

  const save = () => {
    setBusy(true);
    props.onDone('allow', { name, description, instructions, references: [], mcp });
  };

  return (
    <div className="card skdraft">
      <span className="k info">新增 Skill</span>
      <b>確認要存的內容，可以直接改</b>
      <label className="skfld">
        <span>名稱</span>
        <input value={name} maxLength={SKILL_LIMITS.name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="skfld">
        <span>什麼時候用</span>
        <textarea className="sm" value={description} onChange={(e) => setDescription(e.target.value)} />
        <Count n={description.length} max={SKILL_LIMITS.description}>
          {null}
        </Count>
      </label>
      <label className="skfld">
        <span>做法</span>
        <textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} />
        <Count n={instructions.length} max={SKILL_LIMITS.instructions}>
          {null}
        </Count>
      </label>
      <div className="skfld">
        <span>需要的 MCP 伺服器</span>
        <div className="mlist">
          <McpNeedRows value={mcp} onChange={setMcp} />
        </div>
      </div>
      {names.includes(name.trim()) && (
        <p className="warnt">已經有同名的 Skill「{name.trim()}」，儲存會另外新增一個。</p>
      )}
      <p>
        {preselected
          ? '這段對話用過的、做法要用到的 MCP 伺服器已經選好。'
          : '沒有預先選 MCP 伺服器；這個 Skill 要用的話，請勾選。'}
        所有個人檔案共用，會在目前的個人檔案啟用。參考檔存好後到 設定 → Skill 加。
      </p>
      <div className="acts">
        <button className="btn" disabled={busy} onClick={() => props.onDone('deny')}>
          取消
        </button>
        <button className="btn pri" disabled={busy} onClick={save}>
          儲存
        </button>
      </div>
    </div>
  );
}
