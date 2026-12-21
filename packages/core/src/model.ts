// 這次回答用的模型（06）：Mastra 的模型設定、錯誤先遮掉機密、請求整理、計時；深度思考的參數；每一步的結束資訊
import { ModelRouterLanguageModel, getModelReasoningOptions } from '@mastra/core/llm';
import type { AgentExecutionOptions } from '@mastra/core/agent';
import { APICallError, wrapLanguageModel } from 'ai';
import { customUrl, isCustomKind, type LlmConfig } from '@projecta/shared';
import { maskSecrets, RESPONSE_BODY_MAX } from './errors.js';
import { shapePrompt } from './tool-output.js';
import { Translator } from './translate.js';

/** Mastra 的模型設定：每次回答各自產生，Key 只存在這次回答（03 §4） */
export function modelConfig(llm: LlmConfig) {
  if (isCustomKind(llm.kind)) {
    return {
      id: `custom/${llm.model}` as const,
      url: customUrl(llm.kind, llm.url),
      apiKey: llm.apiKey || 'none',
    };
  }
  return { id: `${llm.kind}/${llm.model}` as `${string}/${string}`, ...(llm.apiKey ? { apiKey: llm.apiKey } : {}) };
}

/** 每次呼叫模型的計時和大小（只有數字，不含內容；2026-11-30 查「送出到開始思考很慢」） */
export interface ModelCallTiming {
  /** 這次回答第幾次呼叫模型 */
  step: number;
  /** 從回答開始到這次呼叫模型（App 自己的準備：讀紀錄、記憶、MCP 工具） */
  sinceStartMs: number;
  /** 呼叫模型到收到第一個內容（思考、文字或工具呼叫）：LLM 伺服器讀請求、開始回答 */
  firstChunkMs: number;
  /** 請求大小：對話紀錄（含指示）幾字、工具幾個、工具說明（名稱、說明、參數格式）幾字 */
  promptChars: number;
  tools: number;
  toolChars: number;
}

/** 每一步怎麼結束（只有原因和數字，不含內容；技術驗證 51：原本只記「呼叫模型」，伺服器中途結束時查不到原因） */
export interface StepFinishInfo {
  /** AI SDK 的結束原因（stop、tool-calls、length、content-filter、other、error） */
  reason: string;
  /** 伺服器原本回的（例如 SGLang 的 abort；AI SDK 不認得的都歸成 other） */
  rawReason?: string;
  inputTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
}

/** 從 Mastra 的 step-finish chunk 取出結束原因和 token 數 */
export function stepFinishInfo(chunk: unknown): StepFinishInfo {
  const p = ((chunk as { payload?: Record<string, unknown> }).payload ?? {}) as {
    stepResult?: { reason?: unknown; rawReason?: unknown };
    output?: { usage?: Record<string, unknown> };
  };
  const u = p.output?.usage ?? {};
  const num = (v: unknown) => (typeof v === 'number' ? v : undefined);
  const info: StepFinishInfo = { reason: String(p.stepResult?.reason ?? '') };
  if (typeof p.stepResult?.rawReason === 'string') info.rawReason = p.stepResult.rawReason;
  for (const k of ['inputTokens', 'outputTokens', 'reasoningTokens'] as const) {
    const v = num(u[k]);
    if (v !== undefined) info[k] = v;
  }
  return info;
}

/** 錯誤訊息裡要遮掉的值：API Key */
export function secretsOf(llm: LlmConfig): (string | undefined)[] {
  return [llm.apiKey];
}

/** 錯誤分類要的資料（回答、測試連線、讀模型清單都用這份）：遮掉機密；自訂網址的錯誤訊息會提到網址 */
export function errorCtx(llm: LlmConfig): { secrets: (string | undefined)[]; customUrl?: string } {
  return {
    secrets: secretsOf(llm),
    ...(isCustomKind(llm.kind) ? { customUrl: customUrl(llm.kind, llm.url) } : {}),
  };
}

/** 把 Mastra 的串流翻成事件（回答、測試連線共用） */
export function translatorFor(llm: LlmConfig): Translator {
  return new Translator(errorCtx(llm));
}

/**
 * 產生這次回答用的模型。錯誤在進到 Mastra 之前先清掉：
 * Mastra 會把原始錯誤（含提供者的回應內容，例如「Incorrect API key provided: <Key>」）存進資料庫，
 * 事後再改也還留在 SQLite 的 WAL 檔裡，所以要在源頭處理（03 §4「Key 不寫檔」）。保留狀態碼和能不能重試。
 * 伺服器的回應內容遮掉 Key、限制長度後保留：真正的原因（例如「內容超過 131072 個 token」）在這裡（2026-11-27）
 */
export function createModel(llm: LlmConfig, onCall?: (t: ModelCallTiming) => void, startedAt = Date.now()) {
  const secrets = secretsOf(llm);
  let step = 0;
  let size = { promptChars: 0, tools: 0, toolChars: 0 };
  const clean = (e: unknown): unknown => {
    if (APICallError.isInstance(e))
      return new APICallError({
        message: maskSecrets(e.message, secrets),
        url: '',
        requestBodyValues: {},
        ...(e.statusCode !== undefined ? { statusCode: e.statusCode } : {}),
        ...(e.responseBody ? { responseBody: maskSecrets(e.responseBody, secrets).slice(0, RESPONSE_BODY_MAX) } : {}),
        isRetryable: e.isRetryable,
      });
    if (e instanceof Error) {
      const out = new Error(maskSecrets(e.message, secrets));
      out.name = e.name;
      return out;
    }
    return new Error(maskSecrets(String(e), secrets));
  };
  return wrapLanguageModel({
    model: new ModelRouterLanguageModel(modelConfig(llm)) as never,
    middleware: {
      // 請求整理（tool-output.ts）：工具結果、照現在的「看圖片」設定拿掉圖片；資料庫裡的不動
      transformParams: async ({ params }) => {
        const next = { ...params, prompt: shapePrompt(params.prompt, { vision: !!llm.vision }) };
        if (onCall)
          size = {
            promptChars: JSON.stringify(next.prompt).length,
            tools: next.tools?.length ?? 0,
            toolChars: next.tools ? JSON.stringify(next.tools).length : 0,
          };
        return next;
      },
      wrapStream: async ({ doStream }) => {
        const callAt = Date.now();
        const info = { step: ++step, sinceStartMs: callAt - startedAt, ...size };
        let reported = false;
        try {
          const r = await doStream();
          return {
            ...r,
            stream: r.stream.pipeThrough(
              new TransformStream({
                transform(part, c) {
                  // 第一個真正的內容（不算 stream-start、response-metadata 這類開頭資訊）
                  if (!reported && onCall && !['stream-start', 'response-metadata', 'raw'].includes(part.type)) {
                    reported = true;
                    onCall({ ...info, firstChunkMs: Date.now() - callAt });
                  }
                  c.enqueue(part.type === 'error' ? { ...part, error: clean(part.error) } : part);
                },
              }),
            ),
          };
        } catch (e) {
          throw clean(e);
        }
      },
      wrapGenerate: async ({ doGenerate }) => {
        try {
          return await doGenerate();
        } catch (e) {
          throw clean(e);
        }
      },
    },
  });
}

/** Mastra 的 providerOptions 型別（套件沒有直接匯出，從 stream 的參數取） */
type ProviderOptions = NonNullable<AgentExecutionOptions['providerOptions']>;

/** 深度思考（05、06 §7）：模型支援時用預設程度 */
export function reasoningOptions(llm: LlmConfig): ProviderOptions | undefined {
  if (!llm.reasoning) return undefined;
  // 自訂網址的伺服器：Mastra 把 providerOptions.custom 的欄位原封不動放進請求內容
  // - OpenAI 相容（SGLang、vLLM 等）：Gemma、Qwen 這類樣板看 chat_template_kwargs.enable_thinking 決定要不要思考
  // - Ollama：OpenAI 相容介面用 reasoning_effort 打開思考
  // 開關關的時候不送（伺服器預設），避免不認得這個欄位的伺服器回錯誤
  if (llm.kind === 'ollama') return { custom: { reasoningEffort: 'medium' } };
  if (isCustomKind(llm.kind)) return { custom: { chat_template_kwargs: { enable_thinking: true } } };
  const opts = getModelReasoningOptions(`${llm.kind}/${llm.model}`);
  if (!opts?.length) return undefined;
  const effort = opts.find((o) => o.type === 'effort');
  const budget = opts.find((o) => o.type === 'budget_tokens');
  if (llm.kind === 'anthropic')
    return {
      anthropic: {
        thinking: {
          type: 'enabled',
          budgetTokens: Math.max(budget?.type === 'budget_tokens' ? (budget.min ?? 1024) : 1024, 4096),
        },
      },
    };
  if (llm.kind === 'google') return { google: { thinkingConfig: { includeThoughts: true } } };
  if (effort?.type === 'effort') {
    const v = effort.values.includes('medium') ? 'medium' : effort.values[0];
    return { [llm.kind]: { reasoningEffort: v } };
  }
  return undefined;
}
