// 錯誤分類（docs/04 §6）：把 Mastra / AI SDK 的錯誤整理成 8 類，並遮掉 Key
// 技術驗證 spikes/10：錯誤是 error chunk（不丟例外），裡面有 stack、responseBody，不能直接轉給畫面
import { ERROR_INFO, type ErrorCategory } from '@projecta/shared';
import { redact } from '@projecta/shared/node';

export interface ClassifiedError {
  category: ErrorCategory;
  message: string;
  retryable: boolean;
  /** 詳細資訊（10 §6.3「詳細資訊 ›」）：狀態碼和原始訊息，已遮掉 Key */
  detail?: string;
}

interface ErrorLike {
  name?: string;
  message?: string;
  statusCode?: number;
  code?: string;
  cause?: unknown;
}

/** 依「值」遮掉機密：Key 不一定長得像 sk-…（例如公司內部伺服器的 Key 可能是任何字） */
export function maskSecrets(text: string, secrets: readonly (string | undefined)[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 3) out = out.split(s).join('[已遮掉]');
  return redact(out);
}

const NETWORK =
  /ECONNREFUSED|ENOTFOUND|ETIMEDOUT|ECONNRESET|EAI_AGAIN|Cannot connect|fetch failed|network|socket hang up/i;

export function classifyError(
  err: unknown,
  ctx: { secrets?: readonly (string | undefined)[]; customUrl?: string } = {},
): ClassifiedError {
  const e = (err && typeof err === 'object' ? err : { message: String(err) }) as ErrorLike;
  const status = typeof e.statusCode === 'number' ? e.statusCode : undefined;
  const raw = String(e.message ?? '');
  let category: ErrorCategory;
  if (status === 401 || status === 403) category = 'apiKey';
  else if (status === 429) category = 'rateLimit';
  else if (status === 404 || status === 400 || status === 422) category = 'modelConfig';
  else if (status !== undefined && status >= 500) category = 'providerDown';
  else if (NETWORK.test(raw) || NETWORK.test(String(e.code ?? ''))) category = 'network';
  else category = 'unknown';

  const info = ERROR_INFO[category];
  let message = info.message;
  // 自訂網址回 404 而且網址沒有 /v1：多提示一句（09 §6 決定 ②）
  if (category === 'modelConfig' && status === 404 && ctx.customUrl && !/\/v\d+\/?$/.test(ctx.customUrl))
    message += '，網址後面可能要加 /v1';
  const detail = maskSecrets(
    [status ? `HTTP ${status}` : '', e.name ?? '', raw].filter(Boolean).join(' · '),
    ctx.secrets ?? [],
  );
  return { category, message, retryable: info.retryable, detail: detail.slice(0, 500) };
}
