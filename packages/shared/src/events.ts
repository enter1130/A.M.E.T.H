// 回答事件的格式（規格見 docs/04-事件格式.md）
// Agent 送出、經過 Main 轉送給畫面；畫面用 chat.onEvent 接收
import type { UnreadableFile } from './models.js';

/** Agent 目前的狀態（04 §4，共 7 種） */
export type AgentState =
  | 'queued' // 排隊中
  | 'thinking' // 思考中
  | 'usingTool' // 使用工具中
  | 'awaitingApproval' // 等待確認（含 MCP 伺服器要你填資料）
  | 'done' // 完成
  | 'failed' // 失敗
  | 'stopped'; // 已停止

/**
 * 結束原因（04 §5）。length、contentFilter：模型那邊切掉了回答（AI SDK 的 finishReason
 * 'length'、'content-filter'），狀態還是完成，但回答不完整，畫面要說（2026-12-08）
 */
export type FinishReason =
  | 'complete'
  | 'stepLimit'
  | 'length'
  | 'contentFilter'
  /** 伺服器用不認得的原因結束（AI SDK 的 other，例如 SGLang 中止請求），2026-12-08 技術驗證 51 */
  | 'incomplete'
  /** 做完了，但整個回答一個字都沒寫（只有思考或工具），2026-12-08 技術驗證 51 */
  | 'noAnswer'
  | 'stopped'
  /**
   * 中途斷掉：助理（Agent）當掉，Main 代替它收尾（全面檢查第二組 6）。畫面跟重開後讀到的沒存進紀錄的回答一樣寫「沒回答完 · 重試」，
   * 原本送「發生內部錯誤」，等助理再運作、讀到紀錄才換成「沒回答完」，同一件事兩種說法
   */
  | 'interrupted'
  | 'error';

/** 回答有結束、但沒說完，畫面給「繼續」的結束原因 */
const CUT_REASONS = ['stepLimit', 'length', 'contentFilter', 'incomplete', 'noAnswer'] as const;
export type CutReason = (typeof CUT_REASONS)[number];
export const isCutReason = (r: unknown): r is CutReason => (CUT_REASONS as readonly unknown[]).includes(r);

/** 狀態是「完成」的結束原因（回答有結束，只是可能不完整） */
export const isDoneReason = (r: FinishReason): boolean => r === 'complete' || isCutReason(r);

/** 錯誤分類（04 §6，共 9 種；「未設定 LLM」2026-11-25 起送出前就擋住，用不到，2026-12-21 拿掉） */
export type ErrorCategory =
  | 'apiKey' // 2. API Key 錯誤
  | 'rateLimit' // 3. 額度或頻率限制
  | 'network' // 4. 網路問題
  | 'modelConfig' // 5. 模型設定錯誤（只有確定是模型名稱錯：404，或伺服器說找不到模型）
  | 'providerDown' // 6. 提供者服務異常
  | 'internal' // 7. App 內部錯誤
  | 'unknown' // 8. 其他
  | 'requestRejected' // 9. 伺服器拒絕這次請求（400 等：不接受圖片…；2026-11-27 新增，原本都當成模型設定錯誤）
  // 10. 對話內容超過模型能處理的長度（2026-12-08 從 9 分出來：同一個對話重試一定再失敗，改給「在新對話重問」「設定上下文長度」）
  | 'contextTooLong';

/** 每種錯誤的分類名稱（錯誤卡「詳細」裡的「分類：」）、給使用者看的訊息、能不能重試（04 §6） */
export const ERROR_INFO: Readonly<Record<ErrorCategory, { label: string; message: string; retryable: boolean }>> = {
  apiKey: { label: 'API Key 錯誤', message: 'API Key 無效', retryable: false },
  rateLimit: { label: '額度或頻率限制', message: '請求太頻繁或額度不足，請稍後再試', retryable: true },
  network: { label: '網路問題', message: '網路連線失敗', retryable: true },
  modelConfig: { label: '模型設定錯誤', message: '模型設定有誤', retryable: false },
  providerDown: { label: '提供者服務異常', message: 'LLM 服務暫時異常，請稍後再試', retryable: true },
  internal: { label: 'App 內部錯誤', message: '發生內部錯誤', retryable: true },
  unknown: { label: '其他', message: '發生未知錯誤', retryable: true },
  requestRejected: { label: '伺服器拒絕請求', message: 'LLM 伺服器拒絕了這次請求', retryable: true },
  contextTooLong: { label: '內容太長', message: '這個對話的內容超過模型能處理的長度', retryable: false },
};

/** 共同欄位（04 §3） */
interface EventBase {
  /** 回答 ID（chat.send 回傳的） */
  runId: string;
  /** 對話 ID */
  threadId: string;
  /** 流水號：每次回答從 1 開始，依序加 1 */
  seq: number;
  /** 保留給未來擴充，第一版不放內容 */
  metadata?: Record<string, unknown>;
}

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
}

/** 12 種事件（04 §5；第 12 種 2026-11-30 加；第 9 種「需要輸入」2026-12-08 拿掉，併進第 7 種；第 13 種 2026-12-09 加） */
export type ChatEventBody =
  | { type: 'start'; provider: string; model: string } // 1. 開始
  | { type: 'state'; state: AgentState } // 2. 狀態改變
  | { type: 'text'; text: string } // 3. 文字片段
  | { type: 'reasoning'; text: string } // 4. 思考過程
  | { type: 'toolCall'; toolCallId: string; toolName: string; args: unknown } // 5. 工具呼叫
  | {
      type: 'toolResult';
      toolCallId: string;
      result: unknown;
      isError: boolean;
      /** 這一步做出來的檔案的實際位置（寫入、修改、複製、搬移做完時，回答裡的檔案標籤用，UI-34、全面檢查） */
      files?: string[];
    } // 6. 工具結果
  | ({ type: 'approvalRequired'; toolCallId: string } & ApprovalCard) // 7. 需要確認
  | {
      type: 'userResponded';
      toolCallId: string;
      decision?: ApprovalDecision;
    } // 8. 使用者已回覆
  | { type: 'error'; category: ErrorCategory; message: string; retryable: boolean; detail?: string } // 10. 錯誤
  | { type: 'finish'; reason: FinishReason; usage?: TokenUsage } // 11. 結束
  | { type: 'toolProgress'; toolCallId: string; status: RemoteTaskStatus; since?: string } // 12. 工具進度（MCP 遠端工作的狀態，只在改變時送；since 是工作開始的時間）
  | { type: 'organize'; phase: 'start' | 'end' | 'failed' } // 13. 整理之前的對話（觀察記憶要停下來整理時；技術驗證 52、UI-16）
  | { type: 'mcpWait'; servers: string[] } // 14. 等還在連線的 MCP 伺服器（名稱；等完送空的，全面檢查 08D-34）
  | { type: 'unreadable'; files: UnreadableFile[] }; // 15. 有附件讀不到（附件資料夾裡的檔名、原因；只在有讀不到的時候送，全面檢查）

/** 確認卡的種類（07 §3.2；login：技術驗證 40；input：技術驗證 45） */
export type ApprovalLevel = 'confirm' | 'danger' | 'login' | 'input';

/**
 * 確認卡上「這一步要做什麼」（UI-33）：由說明要不要問的那一層（各工具的 Describe）算好，畫面照種類顯示，不自己猜參數
 */
export type ApprovalShow =
  /** 參數一列一個（MCP 工具：伺服器在參數說明裡給的名稱，沒有就是參數名稱；值） */
  | { kind: 'fields'; fields: { label: string; value: string }[] }
  /** 檔案、資料夾一列一個：名稱，下面一行小字（移到哪裡、改名為什麼、在哪個資料夾） */
  | { kind: 'items'; items: { name: string; sub: string }[] }
  /** 要寫進去的整份內容（寫入檔案、長期記憶）；overwrite：已經有這個檔案，會蓋掉 */
  | { kind: 'text'; text: string; overwrite?: true }
  /** 修改檔案：原本、改成 */
  | { kind: 'edit'; before: string; after: string };

/** 確認卡（事件「需要確認」、App 重開後還原的暫停回答共用這一份） */
export interface ApprovalCard {
  toolName: string;
  args: unknown;
  reason: string;
  /**
   * 哪一種卡：需確認（可以「一律允許」）、危險（每次都問，沒有「一律允許」）、login（要重新登入）、
   * input（MCP 伺服器執行工具時要你填資料，技術驗證 45）。
   * 由工具的等級決定，畫面照這個顯示（2026-12-08：原本畫面自己寫死哪些工具是危險的）
   */
  level: ApprovalLevel;
  /** 標題下面的說明：這次讀過外部內容，所以要先問（UI-27、技術驗證 97） */
  note?: string;
  /** 本來就每次都問的操作（刪除）：卡上一行橘字說為什麼沒有「一律允許」，跟「會蓋掉舊檔」那一行同一種（全面檢查） */
  warn?: string;
  /** 這一步要做什麼（UI-33）；沒有就是只有標題 */
  show?: ApprovalShow;
  /** 可以改內容的卡：上一次按了之後存不了的原因（卡片帶著你改過的內容再跳一次） */
  problem?: string;
  /** MCP 伺服器的登入過期，要重新登入（技術驗證 40、UI-14）；沒有就是一般的確認 */
  login?: ApprovalLogin;
  /** MCP 伺服器要你填的資料（level 是 input） */
  input?: ApprovalInput;
}

/** 使用者在確認卡上的決定：允許這一次、一律允許（只有需確認等級的有）、拒絕 */
export const APPROVAL_DECISIONS = ['allow', 'allowAlways', 'deny'] as const;
export type ApprovalDecision = (typeof APPROVAL_DECISIONS)[number];

/**
 * MCP 伺服器要你填的一個欄位（MCP elicitation 表單的一項，技術驗證 45）。
 * App 支援的：文字、數字、整數、是否、單選；其他的（多選、網址模式）Agent 直接回「拒絕」，不跳卡
 */
export interface InputField {
  key: string;
  type: 'string' | 'number' | 'integer' | 'boolean';
  /** 欄位名稱（伺服器沒給就用 key） */
  title: string;
  description?: string;
  required: boolean;
  /** 單選的選項 */
  options?: { value: string; label: string }[];
  default?: string | number | boolean;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  /** 文字的格式（email、uri、date、date-time） */
  format?: string;
}

/** MCP 伺服器執行工具時要你填的資料（技術驗證 45） */
export interface ApprovalInput {
  /** 伺服器名稱 */
  server: string;
  /** 伺服器的說明（照原文顯示） */
  message: string;
  /** 要填的欄位（照伺服器給的順序） */
  fields: InputField[];
}

/** 要重新登入的 MCP 伺服器：Main 在那個個人檔案登入，登入好了自動接回 */
export interface ApprovalLogin {
  serverId: string;
  profileId?: string;
  /** 伺服器名稱 */
  server: string;
}

/** MCP 遠端工作（Tasks，SEP-2663）的狀態 */
export type RemoteTaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';

export type ChatEvent = EventBase & ChatEventBody;
