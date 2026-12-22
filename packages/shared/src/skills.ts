// Skill（第二版，07 §5.9 ②、09 §17）：畫面、Main、Agent 都用得到的型別和上限
// Skill 存在 userData/skills/<內部名稱>/SKILL.md（標準格式，Mastra 原生讀取）；中文名稱放 metadata。
// 「使用時要填的欄位」2026-12-08 拿掉（原生的 SKILL.md 沒有輸入欄位，技術驗證 47）：要先問什麼寫在做法裡，助理在對話裡問

export interface SkillReference {
  /** 檔名（只收 .md、.txt） */
  file: string;
  text: string;
}

/**
 * Skill 需要的一個 MCP 伺服器（07 §5.9 ⑤）：存在 SKILL.md 標準的 compatibility（{ mcp: [...] }）。
 * 用 ID 比對；ID 找不到時（別台電腦匯入、伺服器被刪掉）用名稱顯示
 */
export interface SkillMcpNeed {
  id: string;
  name: string;
}

/** 新增、編輯、匯入確認用的完整內容 */
export interface SkillDraft {
  /** 中文名稱 */
  name: string;
  /** 什麼時候用（助理靠這段判斷要不要用） */
  description: string;
  /** 做法（Markdown） */
  instructions: string;
  references: SkillReference[];
  /** 需要的 MCP 伺服器（沒有＝不需要外部工具） */
  mcp?: SkillMcpNeed[];
  /** 從哪個檔案匯入的（顯示「匯入」標籤） */
  importedFrom?: string;
}

export interface SkillDetail extends SkillDraft {
  /** 內部名稱（Mastra 規定只能小寫英文、數字、連字號），App 自動產生，例如 skill-7f3a */
  id: string;
}

/** 給助理看的一個 Skill（skill_list 的每一筆，Main 的 skills.list）；工具的 outputSchema 照這個型別寫（packages/tools 的 skills.ts） */
export interface SkillBrief {
  id: string;
  name: string;
  description: string;
  instructions: string;
  /** 在這次回答的個人檔案有沒有啟用 */
  enabled: boolean;
}

/** 清單的一列 */
export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  imported: boolean;
  /** 目前的個人檔案有沒有啟用 */
  enabled: boolean;
  /** 需要、但現在用不了的 MCP 伺服器（有的話：助理拿不到這個 Skill，打 / 選了跳提示，07 §5.9 ⑤、UI-36 ①） */
  missingMcp: SkillMcpMissing[];
}

/** Skill 需要、現在用不了的 MCP 伺服器：這個個人檔案沒開啟，或開了但沒連上（需要登入、連不上） */
export interface SkillMcpMissing {
  name: string;
  why: 'off' | 'login' | 'error';
}
const MISSING_WHY: Record<SkillMcpMissing['why'], string> = {
  off: '這個個人檔案沒開啟',
  login: '需要登入',
  error: '連不上',
};
/** 為什麼用不了（畫面、送出時的錯誤同一份字） */
export const mcpMissingWhy = (m: SkillMcpMissing): string => MISSING_WHY[m.why];
/** 「Notion（需要登入）、GitHub（這個個人檔案沒開啟）」 */
export const mcpMissingText = (list: readonly SkillMcpMissing[]): string =>
  list.map((m) => `${m.name}（${mcpMissingWhy(m)}）`).join('、');

/**
 * 上限（07 §5.9 ②；Mastra 的描述最多 1,024 字）。
 * 做法、參考檔是用工具結果交給模型的，App 內建工具的結果超過 40,000 字會截斷（tool-output.ts 的 OTHER_RESULT_MAX），
 * 所以每份最多 30,000 字（讀文件工具一次最多也是 30,000 字，同樣的理由）；2026-12-04 做法從 20,000 加大、參考檔從 10 個加到 30 個（使用者匯入的 Skill 超過）
 */
export const SKILL_LIMITS = {
  description: 1_024,
  instructions: 30_000,
  references: 30,
  referenceText: 30_000,
  mcp: 20,
} as const;

/** 參考檔只收文字檔；腳本和其他檔案不帶、不執行（決定 ⑤）。不能當參考檔的原因（設定頁加檔、Main 存的時候同一句，全面檢查 08F-30），可以是 null */
export const skillReferenceProblem = (file: string): string | null =>
  /^skill\.md$/i.test(file)
    ? 'SKILL.md 是 Skill 的做法，不能當參考檔'
    : /\.(md|txt)$/i.test(file)
      ? null
      : '參考檔只收 .md、.txt';
export const isSkillReferenceFile = (file: string): boolean => !skillReferenceProblem(file);

/** 刪 Skill 時，指定它的任務那一句（設定頁的確認框、對話裡的確認卡同一句，UI-40、UI-42）；沒有任務是空字串 */
export const skillUsageText = (tasks: readonly string[]): string =>
  tasks.length
    ? `任務${tasks.map((n) => `「${n}」`).join('')}指定了它，重複的會暫停，要改成別的 Skill 才能再執行。`
    : '';

/**
 * 使用者在「新增 Skill」「修改 Skill」卡上改了哪些（filled：助理填的，saved：按「儲存」「儲存變更」存的）。
 * 工具照這個告訴模型，模型才不會照自己原本填的說（跟任務同一個做法，技術驗證 96；全面檢查第二組 10）
 */
export function skillDraftChanges(
  filled: Pick<SkillDraft, 'name' | 'description' | 'instructions'> & { mcp?: readonly SkillMcpNeed[] },
  saved: Pick<SkillDraft, 'name' | 'description' | 'instructions'> & { mcp?: readonly SkillMcpNeed[] },
): string[] {
  const out: string[] = [];
  if (filled.name.trim() !== saved.name.trim()) out.push(`名稱「${filled.name.trim()}」→「${saved.name.trim()}」`);
  if (filled.description.trim() !== saved.description.trim()) out.push('什麼時候用改了');
  if (filled.instructions.trim() !== saved.instructions.trim()) out.push('做法改了');
  const mcp = (m?: readonly SkillMcpNeed[]) =>
    (m ?? [])
      .map((x) => x.id)
      .sort()
      .join();
  if (filled.mcp && mcp(filled.mcp) !== mcp(saved.mcp)) out.push('需要的 MCP 伺服器改了');
  return out;
}
