// Skill 的表單（10 §8、UI-26）：設定頁的新增 / 編輯、對話中的「新增 Skill」確認卡共用，跟任務的表單（TaskForm）同一種排法
// 名稱、什麼時候用、做法（下面一行字數）、需要的 MCP 伺服器（07 §5.9 ⑤、UI-11）；參考檔和刪除只在設定頁（Skills.tsx）
import { useState, type ReactNode } from 'react';
import { SKILL_LIMITS, type SkillDraft, type SkillMcpNeed } from '@projecta/shared';
import { McpNeedRows } from './McpNeeds';
import { useSkills } from './useSkills';

type Fields = Pick<SkillDraft, 'name' | 'description' | 'instructions'> & { mcp: SkillMcpNeed[] };

/**
 * id：編輯中的 Skill（同名檢查不算自己）；onGoMcp：還沒有任何 MCP 伺服器時多一列「前往 MCP 伺服器…」（設定頁才有）
 */
export function useSkillForm(
  init: Pick<SkillDraft, 'name' | 'description' | 'instructions' | 'mcp'>,
  opts: { id?: string; onGoMcp?: () => void } = {},
): { el: ReactNode; fields: Fields } {
  const [name, setName] = useState(init.name);
  const [description, setDescription] = useState(init.description);
  const [instructions, setInstructions] = useState(init.instructions);
  const [mcp, setMcp] = useState<SkillMcpNeed[]>(init.mcp ?? []);
  const same = useSkills().list?.some((x) => x.id !== opts.id && x.name === name.trim());

  const el = (
    <div className="dform">
      <div className="group">
        <div className="gr">
          <span className="lbl">名稱</span>
          <input
            type="text"
            className="wide"
            maxLength={SKILL_LIMITS.name}
            placeholder="例如：整理週報"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
      </div>
      {same && <p className="gnote warnt">已經有同名的 Skill「{name.trim()}」，儲存會另外新增一個。</p>}
      <div className="group">
        <div className="gr col">
          <span>什麼時候用</span>
          <textarea
            className="ta"
            placeholder="例如：使用者要寫週報、整理這週做了什麼時使用。做法寫在下面，不要寫在這裡"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <Count n={description.length} max={SKILL_LIMITS.description}>
            <small>助理靠這段判斷要不要自己拿來用</small>
          </Count>
        </div>
        <div className="gr col">
          <span>做法</span>
          <textarea
            className="ta big"
            placeholder="一步一步寫下怎麼做"
            value={instructions}
            onChange={(e) => setInstructions(e.target.value)}
          />
          <Count n={instructions.length} max={SKILL_LIMITS.instructions}>
            <small>可以用 Markdown</small>
          </Count>
        </div>
      </div>
      <div className="gtitle">需要的 MCP 伺服器</div>
      <div className="group">
        <McpNeedRows value={mcp} onChange={setMcp} onGoMcp={opts.onGoMcp} />
      </div>
    </div>
  );
  return { el, fields: { name, description, instructions, mcp } };
}

/**
 * 文字區下面那一行（Skill 表單、角色設定）：左邊說明、右邊「字數 / 上限」；快到上限變橘色，超過變紅色（匯入的可能超過，存的時候 Main 會擋）
 */
export function Count({ n, max, children }: { n: number; max: number; children?: React.ReactNode }) {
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
