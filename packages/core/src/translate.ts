// 事件翻譯（docs/04）：Mastra 的 chunk → 我們自己的事件
// 開頭（開始、思考中）和結尾（狀態改變、結束）由 ChatQueue 負責；這裡只翻中間的內容，最後回報結束原因
// chunk 的順序依技術驗證 spikes/10-mastra-chunks/結果.md
import type { AgentState, ChatEventBody, FinishReason, RemoteTaskStatus, TokenUsage } from '@projecta/shared';
import { STOP_REASON, STOPPED_RESULT } from '@projecta/tools';
import { approvalCard } from './approval.js';
import { classifyError } from './errors.js';

/** 工具結果超過 5,000 字就截斷（04 §7 規則 6） */
export const TOOL_RESULT_MAX = 5_000;

/**
 * 給畫面的工具結果：每個超過 5,000 字的文字欄位只留前面，結構不動（2026-12-08：原本整個轉成字串再切，
 * 畫面認不出 stopped、error 這些欄位，被停止的步驟打勾；讀文件點開看到的是一段 JSON 開頭）。
 * longest：被截的文字裡最長的那段原本幾個字（畫面「共 N 字」）
 */
export function trimForScreen(result: unknown): { result: unknown; longest: number } {
  let longest = 0;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      if (v.length <= TOOL_RESULT_MAX) return v;
      longest = Math.max(longest, v.length);
      return v.slice(0, TOOL_RESULT_MAX);
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return { result: walk(result), longest };
}

/**
 * 畫面不用圖片本身（base64，一張就幾十萬字）：Workspace read_file 讀的圖片拿掉 data，讀文件工具的掃描頁換成張數。
 * 只影響畫面；送給模型的是 Mastra 存的原始結果（tool-output.ts）
 */
export function withoutImageData(result: unknown): unknown {
  if (!result || typeof result !== 'object') return result;
  const r = result as Record<string, unknown>;
  if (r.__workspaceMedia === true) {
    const { data: _d, ...rest } = r;
    return rest;
  }
  return Array.isArray(r.images) ? { ...r, images: `${r.images.length} 張圖片` } : result;
}

/**
 * 這一段串流怎麼結束：回答結束（完成、失敗、停止），或暫停等使用者確認（09 §21：Mastra 的執行前確認或 suspend，
 * 這次回答還沒結束，使用者回覆後用同一個回答 ID 接著跑）
 */
export type RunOutcome =
  | { state: Extract<AgentState, 'done' | 'failed' | 'stopped'>; reason: FinishReason; usage?: TokenUsage }
  | { state: 'suspended'; toolCallId: string };

interface Chunk {
  type: string;
  payload?: Record<string, unknown>;
}

export class Translator {
  private state: AgentState = 'thinking';
  private errored = false;
  private aborted = false;
  private stepLimit = false;
  private cut: 'length' | 'contentFilter' | 'incomplete' | null = null;
  private usage: TokenUsage | undefined;
  /** 暫停在哪一個工具（等使用者確認） */
  private suspendedAt: string | null = null;
  /** 這一段是使用者拒絕（或等確認時按停止）後接回的：拒絕的原因（Mastra 的 tool-output-denied 不帶原因） */
  declineReason: string | null = null;

  constructor(private readonly ctx: { secrets?: readonly (string | undefined)[]; customUrl?: string } = {}) {}

  /** 一個 chunk → 0 到多個事件 */
  push(chunk: Chunk): ChatEventBody[] {
    const p = chunk.payload ?? {};
    const out: ChatEventBody[] = [];
    const setState = (s: AgentState) => {
      if (this.state !== s) {
        this.state = s;
        out.push({ type: 'state', state: s });
      }
    };
    switch (chunk.type) {
      case 'text-delta':
        setState('thinking');
        if (p.text) out.push({ type: 'text', text: String(p.text) });
        break;
      case 'reasoning-delta':
        if (p.text) out.push({ type: 'reasoning', text: String(p.text) });
        break;
      case 'tool-call':
        setState('usingTool');
        out.push({
          type: 'toolCall',
          toolCallId: String(p.toolCallId),
          toolName: String(p.toolName),
          args: p.args ?? {},
        });
        break;
      // 工具執行中要問使用者（Mastra 的 suspend：可以改內容的卡、MCP 驗證身分、填資料）：這一段串流停在這裡，畫面跳卡（技術驗證 21）
      case 'tool-call-suspended': {
        this.suspendedAt = String(p.toolCallId);
        setState('awaitingApproval');
        out.push({
          type: 'approvalRequired',
          toolCallId: String(p.toolCallId),
          ...approvalCard(p.suspendPayload, { toolName: p.toolName }),
        });
        break;
      }
      // MCP 遠端工作（Tasks）的狀態：Mastra 寫進工具的輸出串流（spikes/17）
      case 'tool-output': {
        const o = p.output as { type?: string; status?: string; createdAt?: string } | undefined;
        if (o?.type === 'mcp-task' && o.status)
          out.push({
            type: 'toolProgress',
            toolCallId: String(p.toolCallId),
            status: o.status as RemoteTaskStatus,
            ...(o.createdAt ? { since: o.createdAt } : {}),
          });
        break;
      }
      case 'tool-result':
      case 'tool-error': {
        const isError = chunk.type === 'tool-error' || p.isError === true;
        const { result, longest } = trimForScreen(
          isError
            ? String((p.error as { message?: string })?.message ?? p.error ?? p.result)
            : withoutImageData(p.result),
        );
        const truncated = longest ? { originalLength: longest } : undefined;
        out.push({
          type: 'toolResult',
          toolCallId: String(p.toolCallId),
          result,
          isError,
          ...(truncated ? { truncated } : {}),
        });
        break;
      }
      // 使用者拒絕了（Mastra 的 declineToolCall）：那一步是失敗，原因就是給模型的那句；等確認時按停止的是「已停止」
      case 'tool-output-denied': {
        const reason = this.declineReason ?? '';
        out.push({
          type: 'toolResult',
          toolCallId: String(p.toolCallId),
          result: reason === STOP_REASON ? STOPPED_RESULT : reason,
          isError: reason !== STOP_REASON,
        });
        break;
      }
      case 'error': {
        // 還沒寫出文字就到了輸出上限：Mastra 自己轉成錯誤（details.finishReason 'length'，技術驗證 51）。
        // 跟有寫一部分的一樣算「被輸出上限截斷」，給「繼續」，不當成未知錯誤
        if ((p.error as { details?: { finishReason?: unknown } } | undefined)?.details?.finishReason === 'length') {
          this.cut = 'length';
          break;
        }
        if (this.errored) break; // 一次回答只報一個錯誤
        this.errored = true;
        const c = classifyError(p.error ?? p, this.ctx);
        out.push({
          type: 'error',
          category: c.category,
          message: c.message,
          retryable: c.retryable,
          ...(c.detail ? { detail: c.detail } : {}),
        });
        break;
      }
      case 'abort':
        this.aborted = true;
        break;
      // 整理之前的對話（觀察記憶，技術驗證 52、UI-16）：要停下來整理時 Mastra 送開始、結束或失敗（反思也是這三種）。
      // 失敗但還會再試（retrying）不算結束；背景先整理（buffering-*）不用等，不送給畫面
      case 'data-om-observation-start':
        out.push({ type: 'organize', phase: 'start' });
        break;
      case 'data-om-observation-end':
        out.push({ type: 'organize', phase: 'end' });
        break;
      case 'data-om-observation-failed':
        if (!(chunk as { data?: { retrying?: boolean } }).data?.retrying)
          out.push({ type: 'organize', phase: 'failed' });
        break;
      case 'finish': {
        if (p.stopCause === 'max_steps') this.stepLimit = true;
        const stepResult = p.stepResult as { reason?: string } | undefined;
        if (stepResult?.reason === 'abort') this.aborted = true;
        // 模型那邊切掉了回答（AI SDK 的 finishReason）：狀態還是完成，畫面要說回答不完整
        if (stepResult?.reason === 'length') this.cut = 'length';
        if (stepResult?.reason === 'content-filter') this.cut = 'contentFilter';
        // 伺服器用不認得的原因結束（例如 SGLang 中止請求的 abort，AI SDK 歸成 other）：回答沒有完成（技術驗證 51）
        if (stepResult?.reason === 'other') this.cut = 'incomplete';
        if (stepResult?.reason === 'error' && !this.errored && this.cut !== 'length') {
          this.errored = true;
          const c = classifyError({ message: '回答中斷' }, this.ctx);
          out.push({ type: 'error', category: c.category, message: c.message, retryable: c.retryable });
        }
        const u = (p.output as { usage?: Record<string, unknown> } | undefined)?.usage;
        if (u && typeof u.totalTokens === 'number')
          this.usage = {
            inputTokens: Number(u.inputTokens) || 0,
            outputTokens: Number(u.outputTokens) || 0,
            totalTokens: u.totalTokens,
          };
        break;
      }
    }
    return out;
  }

  /**
   * 執行前要問使用者（Mastra 原生的 tool-call-approval，技術驗證 66）：這一段串流停在這裡，畫面跳確認卡。
   * 卡片（等級、標題）由呼叫的人從工具呼叫算好
   */
  ask(toolCallId: string, card: ReturnType<typeof approvalCard>): ChatEventBody[] {
    this.suspendedAt = toolCallId;
    const out: ChatEventBody[] = [];
    if (this.state !== 'awaitingApproval') {
      this.state = 'awaitingApproval';
      out.push({ type: 'state', state: 'awaitingApproval' });
    }
    out.push({ type: 'approvalRequired', toolCallId, ...card });
    return out;
  }

  /** 串流結束後：結束原因（04 §5） */
  outcome(): RunOutcome {
    const usage = this.usage ? { usage: this.usage } : {};
    if (this.suspendedAt && !this.aborted && !this.errored) return { state: 'suspended', toolCallId: this.suspendedAt };
    if (this.aborted) return { state: 'stopped', reason: 'stopped', ...usage };
    if (this.errored) return { state: 'failed', reason: 'error', ...usage };
    if (this.cut) return { state: 'done', reason: this.cut, ...usage };
    if (this.stepLimit) return { state: 'done', reason: 'stepLimit', ...usage };
    return { state: 'done', reason: 'complete', ...usage };
  }
}
