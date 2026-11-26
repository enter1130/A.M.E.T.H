// 第 2 階段：對話紀錄、LLM 提供者、個人檔案、一般設定的資料格式（docs/03 §2.3、06、08 §2、10 §5）

// ---- 對話紀錄（threads） ----

export interface ThreadSummary {
  id: string;
  title: string;
  /** ISO 時間 */
  createdAt: string;
  updatedAt: string;
  /** 最後一則回答的開頭（側欄小字） */
  preview: string;
  /** 建立這個對話時用的模型（右鍵選單「資訊」） */
  provider?: string;
  model?: string;
}

export interface ThreadMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  /** 深度思考的內容 */
  reasoning?: string;
  createdAt: string;
  /** 回答被停止（05「（已停止）」） */
  stopped?: boolean;
  /** 回答出錯（給畫面顯示錯誤那一行） */
  error?: { category: string; message: string };
}

// ---- LLM 提供者（providers，所有個人檔案共用，06 §7） ----

/** 提供者種類：Mastra 內建的提供者 ID（例如 anthropic），或自訂網址 */
export type ProviderKind = string;
export const CUSTOM_KINDS = ['openai-compatible', 'ollama'] as const;
export const OLLAMA_DEFAULT_URL = 'http://localhost:11434/v1';
export const isCustomKind = (k: ProviderKind) => (CUSTOM_KINDS as readonly string[]).includes(k);

/** 畫面看得到的提供者：沒有 Key 和 HTTP 標頭，只有「已設定 / 未設定」 */
export interface ProviderInfo {
  id: string;
  kind: ProviderKind;
  name: string;
  url?: string;
  hasKey: boolean;
  /** Key 解不開，已清除，要重新輸入（08 §5） */
  keyNeedsReentry: boolean;
  hasHeaders: boolean;
  /** 自訂網址：上次測試連線查到的伺服器模型（模型頁的下拉清單用） */
  models?: string[];
}

/** providers.save 的參數：Key 另外用 setApiKey；標頭只能寫入 */
export interface ProviderInput {
  id?: string;
  kind: ProviderKind;
  name: string;
  url?: string;
  /** 只有自訂網址才用；給了就整組取代，不給就不動 */
  headers?: Record<string, string>;
}

/** 個人檔案選的模型（06 §3） */
export interface ModelChoice {
  providerId: string;
  model: string;
  vision: boolean;
  reasoning: boolean;
}

export interface ProviderTestResult {
  ok: boolean;
  ms: number;
  /** 失敗時的錯誤分類和訊息（04 §6） */
  category?: string;
  message?: string;
  /** 自訂網址：伺服器上的模型（查 <網址>/models，查不到時沒有；09 §6 決定 ②） */
  models?: string[];
}

export type Capability = 'yes' | 'no' | 'unknown';

export interface CatalogModel {
  id: string;
  vision: Capability;
  reasoning: Capability;
  releaseDate?: string;
}

export interface CatalogProvider {
  id: ProviderKind;
  name: string;
  /** 常用的放最上面（06 §4） */
  popular: boolean;
  /** 自訂網址：要填網址，Key 可以不填 */
  custom: boolean;
  defaultUrl?: string;
  models: CatalogModel[];
}

// ---- 個人檔案（第 2 階段只有預設的「我的」，10 §5） ----

export interface Profile {
  id: string;
  name: string;
  /** 怎麼稱呼你（10 §4.1），可以空白 */
  nickname: string;
  model: ModelChoice | null;
}

export interface ProfileUpdate {
  id: string;
  nickname?: string;
}

// ---- 一般設定（settings.json，03 §6） ----

export const MAX_STEPS_DEFAULT = 20;
export const MAX_STEPS_RANGE = [5, 50] as const;

export interface AppSettings {
  maxSteps: number;
  onboarded: boolean;
}

// ---- Main 交給 Agent 的 chat.send（03 §4：Main 附上 LLM 設定和 Key） ----

export interface LlmConfig {
  kind: ProviderKind;
  providerName: string;
  model: string;
  url?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  vision: boolean;
  reasoning: boolean;
}

export interface AgentChatSendArgs {
  threadId?: string;
  text: string;
  /** 個人檔案 ID ＝ Mastra 的 resourceId */
  resourceId: string;
  llm: LlmConfig;
  maxSteps: number;
  nickname: string;
}
