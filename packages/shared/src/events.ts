// 回答事件的格式（規格見 docs/04-事件格式.md）
// Agent 送出、經過 Main 轉送給畫面；畫面用 chat.onEvent 接收

/** Agent 目前的狀態（04 §4，共 8 種） */
export type AgentState =
  | 'queued' // 排隊中
  | 'thinking' // 思考中
  | 'usingTool' // 使用工具中
  | 'awaitingApproval' // 等待確認
  | 'awaitingInput' // 等待輸入
  | 'done' // 完成
  | 'failed' // 失敗
  | 'stopped'; // 已停止

/** 結束原因（04 §5） */
export type FinishReason = 'complete' | 'stepLimit' | 'stopped' | 'error';

/** 錯誤分類（04 §6，共 9 種） */
export type ErrorCategory =
  | 'llmNotConfigured' // 1. 未設定 LLM
  | 'apiKey' // 2. API Key 錯誤
  | 'rateLimit' // 3. 額度或頻率限制
  | 'network' // 4. 網路問題
  | 'modelConfig' // 5. 模型設定錯誤（只有確定是模型名稱錯：404，或伺服器說找不到模型）
  | 'providerDown' // 6. 提供者服務異常
  | 'internal' // 7. App 內部錯誤
  | 'unknown' // 8. 其他
  | 'requestRejected'; // 9. 伺服器拒絕這次請求（400 等：內容太長、不接受圖片…；2026-11-27 新增，原本都當成模型設定錯誤）

/** 每種錯誤給使用者看的訊息、能不能重試（04 §6） */
export const ERROR_INFO: Readonly<Record<ErrorCategory, { message: string; retryable: boolean }>> = {
  llmNotConfigured: { message: '還沒設定 LLM', retryable: false },
  apiKey: { message: 'API Key 無效', retryable: false },
  rateLimit: { message: '請求太頻繁或額度不足，請稍後再試', retryable: true },
  network: { message: '網路連線失敗', retryable: true },
  modelConfig: { message: '模型設定有誤', retryable: false },
  providerDown: { message: 'LLM 服務暫時異常，請稍後再試', retryable: true },
  internal: { message: '發生內部錯誤', retryable: true },
  unknown: { message: '發生未知錯誤', retryable: true },
  requestRejected: { message: 'LLM 伺服器拒絕了這次請求', retryable: true },
};

/** 共同欄位（04 §3） */
export interface EventBase {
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

/** 12 種事件（04 §5；第 12 種 2026-11-30 加） */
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
      truncated?: { originalLength: number };
    } // 6. 工具結果
  | {
      type: 'approvalRequired';
      toolCallId: string;
      toolName: string;
      args: unknown;
      reason: string;
      /** MCP 伺服器的登入過期，要重新驗證身分（技術驗證 40、UI-14）；沒有就是一般的確認 */
      login?: ApprovalLogin;
    } // 7. 需要確認
  | {
      type: 'userResponded';
      toolCallId: string;
      kind: 'approval' | 'input';
      decision?: 'allow' | 'allowAlways' | 'deny';
    } // 8. 使用者已回覆
  | { type: 'inputRequired'; toolCallId: string; toolName: string; message: string; fields: unknown } // 9. 需要輸入
  | { type: 'error'; category: ErrorCategory; message: string; retryable: boolean; detail?: string } // 10. 錯誤
  | { type: 'finish'; reason: FinishReason; usage?: TokenUsage } // 11. 結束
  | { type: 'toolProgress'; toolCallId: string; status: RemoteTaskStatus; since?: string }; // 12. 工具進度（MCP 遠端工作的狀態，只在改變時送；since 是工作開始的時間）

/** 要重新驗證身分的 MCP 伺服器：Main 在那個個人檔案登入，登入好了自動接回 */
export interface ApprovalLogin {
  serverId: string;
  profileId?: string;
  /** 伺服器名稱 */
  server: string;
}

/** MCP 遠端工作（Tasks，SEP-2663）的狀態 */
export type RemoteTaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled';

export type ChatEvent = EventBase & ChatEventBody;
