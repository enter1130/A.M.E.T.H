import type { ActivitySettings } from './activity.js';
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
  /** 任務執行開的對話（09 §19）：清單那一列前面有時鐘圖示、對話最上面一行「任務「名稱」· 時間 自動執行」 */
  task?: ThreadTask;
}

/** 任務執行開的對話記在 Mastra 對話 metadata 的任務資訊 */
export interface ThreadTask {
  id: string;
  name: string;
  /** 這次執行的時間（ISO） */
  at: string;
  /** 錯過了、補做的 */
  makeup?: boolean;
}

/** 回答裡照順序的內容（10 §2：文字和工具照實際發生的順序穿插） */
export type ThreadPart =
  | { type: 'text'; text: string }
  | { type: 'reasoning'; text: string }
  | { type: 'tool'; toolCallId: string; toolName: string; args: unknown; result?: unknown; isError?: boolean };

/** 附件（07 §4）：顯示用的資訊；圖片的 url 是只開放 attachments 資料夾的自訂協定 */
export interface AttachmentInfo {
  name: string;
  kind: 'image' | 'pdf' | 'text';
  url?: string;
  /** App 保存的複本在附件資料夾裡的檔名（Agent 從對話紀錄讀出來） */
  file?: string;
  /** 複本的完整路徑：Main 補上，點檔案標籤開啟用（10 §6.3） */
  path?: string;
}

/** 附件的種類和上限（07 §4.1、§4.3） */
export const ATTACHMENT_EXTS = {
  image: ['.png', '.jpg', '.jpeg', '.webp', '.gif'],
  pdf: ['.pdf'],
  text: ['.txt', '.md', '.csv', '.json', '.log'],
} as const;
export const ATTACHMENT_MAX_COUNT = 5;
export const ATTACHMENT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const ATTACHMENT_MAX_FILE_BYTES = 20 * 1024 * 1024;
export const ATTACHMENT_SCHEME = 'app-attachment';
/** 圖片縮圖的網址：只開放 attachments/<對話ID>/ 的自訂協定（Main 的 index.ts 註冊） */
export const attachmentUrl = (threadId: string, file: string) =>
  `${ATTACHMENT_SCHEME}://${threadId}/${encodeURIComponent(file)}`;
export function attachmentKind(name: string): AttachmentInfo['kind'] | null {
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase();
  for (const [k, list] of Object.entries(ATTACHMENT_EXTS))
    if ((list as readonly string[]).includes(ext)) return k as AttachmentInfo['kind'];
  return null;
}

export interface ThreadMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  /** 深度思考的內容 */
  reasoning?: string;
  createdAt: string;
  /** 提問的附件 */
  attachments?: AttachmentInfo[];
  /** 回答照順序的內容（有工具時才有；只有文字時看 text 就好） */
  parts?: ThreadPart[];
  /** 回答被停止（05「（已停止）」） */
  stopped?: boolean;
  /** 回答出錯（給畫面顯示錯誤那一行） */
  error?: { category: string; message: string };
  /** 這則回答是任務卡執行的（回答最上面一行「執行任務：名稱 ›」，09 §19 決定 ⑤） */
  taskCard?: TaskCardInfo;
  /** 回答的時間和結果：思考秒數、每一步的秒數和確認的決定、步數上限（Agent 記在回答的 metadata，重開 App 後還在；2026-12-02） */
  timing?: AnswerTiming;
}

/** 回答的時間和結果（Agent 照送出的事件記；等確認時暫存在對話的 metadata，App 重開接回後接著記） */
export interface AnswerTiming {
  /** 沒有工具的回答：「已思考 N 秒」 */
  thinkSec?: number;
  /** 停在步數上限：「已達步數上限 · 繼續」 */
  reason?: 'stepLimit';
  /** 每一步（工具呼叫 ID）：花的秒數（等確認的時間也算）、確認的決定、被停止 */
  steps?: Record<string, { sec?: number; decided?: 'allow' | 'allowAlways' | 'deny'; stopped?: boolean }>;
}

/** 任務卡（手動執行的任務）：名稱和指令（點開「執行任務：名稱 ›」看） */
export interface TaskCardInfo {
  id: string;
  name: string;
  prompt: string;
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

// ---- 個人檔案（10 §3、§4.1、§5） ----

/** 類型（10 §3）：工作 / 私人 / 其他 */
export const PROFILE_TYPES = [
  ['work', '工作'],
  ['personal', '私人'],
  ['other', '其他'],
] as const;
export type ProfileType = (typeof PROFILE_TYPES)[number][0];

/** 強調色（10 §3、UI-03）：6 種 Apple 系統色；fill 是有白字的填色（按鈕、提問氣泡、頭像），淺色和深色都用；dark 是深色模式的文字連結 */
export const ACCENT_COLORS = [
  { id: 'blue', name: '藍', fill: '#0071E3', dark: '#0A84FF' },
  { id: 'purple', name: '紫', fill: '#8E44C9', dark: '#BF5AF2' },
  { id: 'green', name: '綠', fill: '#248A3D', dark: '#30D158' },
  { id: 'orange', name: '橘', fill: '#C93400', dark: '#FF9F0A' },
  { id: 'pink', name: '粉', fill: '#C2185B', dark: '#FF375F' },
  { id: 'teal', name: '青', fill: '#0E7C8F', dark: '#40C8E0' },
] as const;
export type AccentColor = (typeof ACCENT_COLORS)[number]['id'];

/** 名稱最多幾個字（10 §4.1） */
export const PROFILE_NAME_MAX = 20;

/** 清單用（側欄選單、設定頁） */
export interface ProfileSummary {
  id: string;
  name: string;
  type: ProfileType;
  color: AccentColor;
  /** 有沒有錯過的任務（個人檔案選單的紅點，10 §5.4） */
  hasMissed?: boolean;
}

export interface Profile extends ProfileSummary {
  /** 怎麼稱呼你（10 §4.1），可以空白 */
  nickname: string;
  model: ModelChoice | null;
}

export interface ProfileInput {
  name: string;
  type: ProfileType;
  color: AccentColor;
  nickname?: string;
}

export interface ProfileUpdate {
  id: string;
  name?: string;
  nickname?: string;
  type?: ProfileType;
  color?: AccentColor;
}

// ---- 一般設定（settings.json，03 §6） ----

export const MAX_STEPS_DEFAULT = 20;
export const MAX_STEPS_RANGE = [5, 50] as const;

/** 外觀（10 §4.7）：跟隨系統 / 淺色 / 深色 */
export type Appearance = 'system' | 'light' | 'dark';

/** 懸浮球的角色（09 §22）：白球（公開版、預設）／小愛（彩蛋：輸入框打「阿列夫一」切換）／halo、halo-alt（另外兩個造型） */
export type BallSkin = 'ball' | 'xiaoai' | 'halo' | 'halo-alt';
export const BALL_SKINS: readonly BallSkin[] = ['ball', 'xiaoai', 'halo', 'halo-alt'];

/** 打開／關掉彩蛋的那句話（09 §22 決定 ②'）：整句只有這幾個字才算，不送給助理 */
export const BALL_SKIN_PHRASE = '阿列夫一';
/** 其他造型的那句話只存雜湊（SHA-256，前面加 BALL_PHRASE_SALT）：程式碼裡看不到原文 */
const BALL_PHRASE_SALT = 'ameth-ball:';
const BALL_PHRASE_HASHES: Record<string, Exclude<BallSkin, 'ball' | 'xiaoai'>> = {
  '2adc953c9c72da10a63f9feb4e8abec93bc7490a93ff7435357024cc00bbfcff': 'halo',
  '3fe5711cf8f6a6f75ad0e55a7b0d10d4cc0aa6652e6ff435068a0c9a759fc627': 'halo-alt',
};

/**
 * 送出的內容是不是切換角色的彩蛋：去掉前後空白後剛好是某一句話，而且沒有附件、Skill、任務。
 * 是的話回傳那個角色，不是回傳 null。長的訊息不用算雜湊（那幾句話都很短）
 */
export async function ballSkinOfPhrase(
  text: string,
  extras: { attachments?: number; skill?: string; task?: string } = {},
): Promise<Exclude<BallSkin, 'ball'> | null> {
  if (extras.attachments || extras.skill || extras.task) return null;
  const t = text.trim();
  if (t === BALL_SKIN_PHRASE) return 'xiaoai';
  if (!t || t.length > 24) return null;
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(BALL_PHRASE_SALT + t));
  const hex = [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return BALL_PHRASE_HASHES[hex] ?? null;
}

export interface AppSettings {
  maxSteps: number;
  /** 助理的名字（10 §4.7，所有個人檔案共用）；空白＝沒取，指示裡不提 */
  assistantName: string;
  onboarded: boolean;
  appearance: Appearance;
  /** 開機自動啟動（07 §5.7），預設關 */
  launchAtLogin: boolean;
  /** 懸浮球：系統匣隱藏了（重開後還記得，09 §10 決定 ⑤） */
  ballHidden?: boolean;
  /** 懸浮球：拖過的位置（球中心，螢幕座標 DIP；09 §10 決定 ③） */
  ballPosition?: { x: number; y: number };
  /** 電腦使用習慣（09 §16）：沒有＝從來沒打開過 */
  activity?: ActivitySettings;
  /** 懸浮球的角色（09 §22）：沒有＝白球 */
  ballSkin?: BallSkin;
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

/**
 * 暫停中、等使用者確認的回答（09 §21：Mastra 的 suspend，存在資料庫裡，App 重開也找得到）。
 * Agent 啟動時列出來交給 Main：Main 用它還原確認卡、任務的「等你確認 24 小時」從 suspendedAt 算
 */
export interface SuspendedRun {
  runId: string;
  threadId: string;
  /** 個人檔案 ID：接回時用這個個人檔案的設定 */
  resourceId: string;
  toolCallId: string;
  toolName: string;
  args: unknown;
  /** 確認卡的標題 */
  reason: string;
  /** 什麼時候暫停的（ISO） */
  suspendedAt: string;
}

export interface AgentChatSendArgs {
  threadId?: string;
  text: string;
  /** 個人檔案 ID ＝ Mastra 的 resourceId */
  resourceId: string;
  llm: LlmConfig;
  maxSteps: number;
  nickname: string;
  /** 助理的名字（10 §4.7），空白＝沒取 */
  assistantName: string;
  /** 這個個人檔案授權的資料夾（07 §3.4，每次附上） */
  folders: string[];
  /** App 自己的資料夾（檔案工具一律不能碰，07 §3.3） */
  appDataDir: string;
  /** 附件（Main 檢查、複製好的；07 §4.5） */
  attachments?: { path: string; name: string; kind: AttachmentInfo['kind']; file: string }[];
  /** 這個個人檔案啟用的 MCP 伺服器 ID（07 §7.3：Agent 只把這些伺服器的工具交給這次回答） */
  mcpServers?: string[];
  /** 這個個人檔案啟用的 Skill（SKILL.md 資料夾的路徑，Main 附上；07 §5.9、09 §17） */
  skills?: string[];
  /** 使用者打 / 指定的 Skill（內部名稱、中文名稱）：這次的指示加一句請它啟用（09 §17 決定 ① A） */
  skill?: { id: string; name: string };
  /** 任務執行（09 §19 決定 ③）：你不在電腦前時不用問就可以做的工具（只對需確認等級的有用，危險的照樣問） */
  allow?: string[];
  /** 任務卡（09 §19 決定 ⑤）：在目前的對話裡跑；這次的指示加一句任務的指令，回答記著是哪個任務 */
  taskCard?: TaskCardInfo;
  /** 任務執行（09 §19 決定 ②）：新對話先建好（固定標題，metadata 記任務），Mastra 自動產生的標題不會蓋掉（技術驗證 20） */
  task?: ThreadTask & { title: string };
}
