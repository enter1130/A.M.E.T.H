// 錯誤分類（docs/04 §6）：把 Mastra / AI SDK 的錯誤整理成 10 類，並遮掉 Key
// 技術驗證 spikes/10：錯誤是 error chunk（不丟例外），裡面有 stack、responseBody，不能直接轉給畫面
import { ERROR_INFO, type ErrorCategory } from '@projecta/shared';
import { redact } from '@projecta/shared/node';

interface ClassifiedError {
  category: ErrorCategory;
  message: string;
  retryable: boolean;
  /** 詳細資訊（10 §6.3「詳細資訊 ›」）：狀態碼、原始訊息和伺服器的回應內容，已遮掉 Key */
  detail?: string;
}

interface ErrorLike {
  name?: string;
  message?: string;
  statusCode?: number;
  code?: string;
  /** 伺服器的回應內容：真正的原因通常在這裡（message 常常只有「Bad Request」） */
  responseBody?: string;
}

/** 依「值」遮掉機密：Key 不一定長得像 sk-…（例如公司內部伺服器的 Key 可能是任何字） */
export function maskSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 3) out = out.split(s).join('[已遮掉]');
  return redact(out);
}

/** 伺服器回應內容最多留幾個字（詳細資訊、日誌用；2026-11-27） */
export const RESPONSE_BODY_MAX = 500;
/** 詳細資訊最多幾個字（全面檢查 01-34：原本寫死在下面） */
const DETAIL_MAX = 800;

const NETWORK =
  /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|Cannot connect|fetch failed|network|socket hang up/i;
// 400 的原因（2026-11-27：原本 400 一律當成模型設定錯誤，使用者看不出是內容太長）
const TOO_LONG =
  /context (length|window)|maximum context|max_model_len|too many tokens|token limit|prompt is too long|too long|exceeds? (the )?(maximum|limit)|input.*too large|request too large/i;
// 模型不接受圖片：要同時提到圖片和「不支援」（原本只要提到 image 就算，例如「image too large」也被說成不接受圖片，全面檢查 01-23）
const NO_IMAGE =
  /(image|vision|multimodal|multi-modal|image_url).{0,60}(not (be )?supported|unsupported|not support|not allowed|not accepted|does not (accept|support))|(not support|unsupported|does not (accept|support)|cannot (accept|process|handle)).{0,60}(image|vision|multimodal|multi-modal|image_url)/i;
// 模型不支援工具（2026-12-08）：Mastra 的模型資料、AI SDK 都沒有「支不支援工具」的欄位，只能看伺服器的錯誤文字。
// 例如 Ollama「… does not support tools」、vLLM「"auto" tool choice requires --enable-auto-tool-choice」。
// 重試也一樣會失敗，要換模型（原本當成「伺服器拒絕」、給「重試」）
const NO_TOOLS =
  /does not support (tools|tool use|tool calling|function calling|functions)|tools? (are|is) not supported|tool choice requires|enable-auto-tool-choice|tool-call-parser|(no endpoints|not) .{0,30}support tool/i;
const NO_MODEL =
  /model.{0,40}(not found|does not exist|not exist|unknown|invalid|not available)|(unknown|invalid) model/i;

export function classifyError(
  err: unknown,
  ctx: { secrets?: readonly (string | undefined)[]; customUrl?: string } = {},
): ClassifiedError {
  const e = (err && typeof err === 'object' ? err : { message: String(err) }) as ErrorLike;
  const status = typeof e.statusCode === 'number' ? e.statusCode : undefined;
  const raw = String(e.message ?? '');
  const body = typeof e.responseBody === 'string' ? e.responseBody : '';
  const why = `${raw}\n${body}`;
  let category: ErrorCategory;
  let message: string | undefined;
  if (status === 401 || status === 403) category = 'apiKey';
  else if (status === 429) category = 'rateLimit';
  else if (status !== undefined && status >= 400 && status < 500 && NO_TOOLS.test(why)) {
    category = 'modelConfig';
    message = '目前的模型不支援工具，請在設定換一個模型';
  } else if (status === 404) category = 'modelConfig';
  else if (status === 413 || (status !== undefined && status >= 400 && status < 500 && TOO_LONG.test(why))) {
    category = 'contextTooLong';
  } else if ((status === 400 || status === 422) && NO_MODEL.test(why)) category = 'modelConfig';
  else if ((status === 400 || status === 422) && NO_IMAGE.test(why)) {
    category = 'requestRejected';
    message = '目前的模型不接受圖片';
  } else if (status !== undefined && status >= 400 && status < 500) category = 'requestRejected';
  else if (status !== undefined && status >= 500) category = 'providerDown';
  else if (NETWORK.test(raw) || NETWORK.test(String(e.code ?? ''))) category = 'network';
  else category = 'unknown';

  const info = ERROR_INFO[category];
  message ??= info.message;
  // 自訂網址回 404 而且網址沒有 /v1：多提示一句（09 §6 決定 ②）
  if (category === 'modelConfig' && status === 404 && ctx.customUrl && !/\/v\d+\/?$/.test(ctx.customUrl))
    message += '，網址後面可能要加 /v1';
  const detail = maskSecrets(
    [
      status ? `HTTP ${status}` : '',
      e.name ?? '',
      raw,
      body && body !== raw ? `伺服器回應：${body.slice(0, RESPONSE_BODY_MAX)}` : '',
    ]
      .filter(Boolean)
      .join(' · '),
    ctx.secrets ?? [],
  );
  return { category, message, retryable: info.retryable, detail: detail.slice(0, DETAIL_MAX) };
}
