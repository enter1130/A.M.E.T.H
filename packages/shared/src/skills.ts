// Skill（第二版，07 §5.9 ②、09 §17）：畫面、Main、Agent 都用得到的型別和上限
// Skill 存在 userData/skills/<內部名稱>/SKILL.md（標準格式，Mastra 原生讀取）；中文名稱、欄位放 metadata

/** 使用時要填的欄位的類型：一行文字、多行文字、日期、選項、資料夾 */
export type SkillFieldType = 'text' | 'multiline' | 'date' | 'select' | 'folder';
export const SKILL_FIELD_TYPES: readonly SkillFieldType[] = ['text', 'multiline', 'date', 'select', 'folder'];

export interface SkillField {
  /** 欄位名稱（顯示，也是填好後交給助理的標題） */
  label: string;
  type: SkillFieldType;
  required: boolean;
  /** 選項（select 才有） */
  options?: string[];
}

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
  fields: SkillField[];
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

/** 清單的一列 */
export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  fields: SkillField[];
  imported: boolean;
  /** 目前的個人檔案有沒有啟用 */
  enabled: boolean;
  /** 需要、但目前的個人檔案沒開啟的 MCP 伺服器名稱（有的話：助理拿不到這個 Skill，打 / 選了跳提示，07 §5.9 ⑤） */
  missingMcp: string[];
}

/**
 * 上限（07 §5.9 ②；Mastra 的描述最多 1,024 字）。
 * 做法、參考檔是用工具結果交給模型的，App 內建工具的結果超過 40,000 字會截斷（tool-output.ts 的 OTHER_RESULT_MAX），
 * 所以每份最多 30,000 字（讀文件工具一次最多也是 30,000 字，同樣的理由）；2026-12-04 做法從 20,000 加大、參考檔從 10 個加到 30 個（使用者匯入的 Skill 超過）
 */
export const SKILL_LIMITS = {
  name: 30,
  description: 1_024,
  instructions: 30_000,
  references: 30,
  referenceText: 30_000,
  fields: 10,
  fieldLabel: 30,
  options: 20,
  mcp: 20,
} as const;

/** 參考檔只收文字檔；腳本和其他檔案不帶、不執行（決定 ⑤） */
export const isSkillReferenceFile = (file: string): boolean => /\.(md|txt)$/i.test(file) && !/^skill\.md$/i.test(file);
