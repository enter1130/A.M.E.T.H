// Skill 的表單（10 §8、UI-26、UI-35）：設定頁的新增 / 編輯、對話中的「新增 Skill」「修改 Skill」確認卡共用，跟任務的表單（TaskForm）同一種排法
// 修改 Skill 卡（UI-42）傳原本的內容：跟原本不一樣的欄位標藍框，旁邊小字「原本 X」（跟修改任務卡同一個樣子）
// 名稱、什麼時候用、做法（下面一行字數，超過打不下去）、需要的 MCP 伺服器（07 §5.9 ⑤、UI-11）；參考檔和刪除只在設定頁（Skills.tsx）
// 填的不對（名稱空白、跟別的 Skill 同名、沒填什麼時候用或做法）：一次說一個，紅字在那一欄下面，外面的「儲存」灰掉
import { type ReactNode } from 'react';
import { NAME_MAX, nameProblem, SKILL_LIMITS, type SkillDraft, type SkillMcpNeed } from '@projecta/shared';
import { useField, type CardDraft } from './cardDraft';
import { McpNeedRows } from './McpNeeds';
import { useSkills } from './useSkills';
import { Count } from './controls';

type Fields = Pick<SkillDraft, 'name' | 'description' | 'instructions'> & { mcp: SkillMcpNeed[] };
/** 「原本」後面的值：換行變空白、太長的截短（跟任務表單一樣 12 個字） */
const short = (s: string) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > 12 ? `${t.slice(0, 12)}…` : t || '空白';
};

/**
 * id：編輯中的 Skill（同名檢查不算自己）；onGoMcp：還沒有任何 MCP 伺服器時多一列「前往 MCP 伺服器…」（設定頁才有）；
 * card：對話裡的確認卡，欄位放在 Main（主視窗和小面板同一份；設定頁沒有）；
 * before：對話中「修改 Skill」卡傳原本的內容（UI-42）。
 * problem：還不能存的原因（顯示在那一欄下面）；沒有是 null
 */
export function useSkillForm(
  init: Pick<SkillDraft, 'name' | 'description' | 'instructions' | 'mcp'>,
  opts: {
    id?: string;
    onGoMcp?: () => void;
    before?: Pick<SkillDraft, 'name' | 'description' | 'instructions'>;
    card?: CardDraft | undefined;
  } = {},
): { el: ReactNode; fields: Fields; problem: string | null } {
  const { card } = opts;
  const [name, setName] = useField(card, 'name', init.name);
  const [description, setDescription] = useField(card, 'description', init.description);
  const [instructions, setInstructions] = useField(card, 'instructions', init.instructions);
  const [mcp, setMcp] = useField<SkillMcpNeed[]>(card, 'mcp', init.mcp ?? []);
  const others = (useSkills().list ?? []).filter((x) => x.id !== opts.id).map((x) => x.name);
  // 一次說一個（跟任務表單一樣），照欄位的順序；Main 存之前用同一份 nameProblem 再檢查一次
  const nameBad = nameProblem(name, others, 'Skill');
  const bad: { field: 'name' | 'description' | 'instructions'; text: string } | null = nameBad
    ? { field: 'name', text: nameBad }
    : !description.trim()
      ? { field: 'description', text: '請填「什麼時候用」：助理靠這段判斷要不要用這個 Skill' }
      : !instructions.trim()
        ? { field: 'instructions', text: '請填做法' }
        : null;
  const errOf = (f: NonNullable<typeof bad>['field']) =>
    bad?.field === f ? <small className="err">{bad.text}</small> : null;
  // 修改 Skill：跟原本不一樣的列加 chg（控制項藍框），「原本 X」放在控制項前面
  const b = opts.before;
  const was = (changed: boolean, old: string) =>
    changed ? { cls: 'gr chg', note: <span className="was">原本 {short(old)}</span> } : { cls: 'gr', note: null };
  const c = {
    name: was(!!b && b.name.trim() !== name.trim(), b?.name ?? ''),
    description: was(!!b && b.description.trim() !== description.trim(), b?.description ?? ''),
    instructions: was(!!b && b.instructions.trim() !== instructions.trim(), b?.instructions ?? ''),
  };

  const el = (
    <div className="dform">
      <div className="group">
        <div className={c.name.cls}>
          <span className="lbl">名稱{errOf('name')}</span>
          {c.name.note}
          <input
            type="text"
            className="wide"
            maxLength={NAME_MAX}
            placeholder="例如：整理週報"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
      </div>
      <div className="group">
        <div className={`${c.description.cls} col`}>
          <span>
            什麼時候用{errOf('description')}
            {c.description.note}
          </span>
          <textarea
            className="ta"
            placeholder="例如：使用者要寫週報、整理這週做了什麼時使用。做法寫在下面，不要寫在這裡"
            maxLength={SKILL_LIMITS.description}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
          <Count n={description.length} max={SKILL_LIMITS.description}>
            <small>助理靠這段判斷要不要自己拿來用</small>
          </Count>
        </div>
        <div className={`${c.instructions.cls} col`}>
          <span>
            做法{errOf('instructions')}
            {c.instructions.note}
          </span>
          <textarea
            className="ta big"
            placeholder="一步一步寫下怎麼做"
            maxLength={SKILL_LIMITS.instructions}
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
  return { el, fields: { name, description, instructions, mcp }, problem: bad?.text ?? null };
}
