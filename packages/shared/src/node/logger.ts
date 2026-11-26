// 日誌（docs/08 §3）：logs/main.log、logs/agent.log；每個最大 5 MB、最多保留 5 份
// 只記：啟動、結束、當掉、重啟、錯誤、工具名稱和結果；不記：對話內容、檔案內容、工具參數、機密
import fs from 'node:fs';
import path from 'node:path';

export const LOG_MAX_BYTES = 5 * 1024 * 1024;
export const LOG_MAX_FILES = 5;

export type LogLevel = 'info' | 'warn' | 'error';

/**
 * 遮掉敏感內容：常見的 API Key 格式、Authorization 標頭、key/token/secret 這類欄位的值。
 * 寫日誌和送出錯誤的「詳細資訊」前都要先經過這裡（08 §1、04 §6）。
 */
export function redact(text: string): string {
  return (
    text
      // sk-xxx、sk-ant-xxx、sk-proj-xxx（OpenAI、Anthropic 等）
      .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, (m) => m.slice(0, 6) + '…[已遮掉]')
      // Google API Key
      .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, 'AIza…[已遮掉]')
      // GitHub Token
      .replace(/\b(ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{10,}/g, '$1_…[已遮掉]')
      // Authorization: Bearer xxx
      .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[已遮掉]')
      // apiKey=xxx、"api_key": "xxx"、token: xxx、secret=xxx、password=xxx
      .replace(
        /((?:api[_-]?key|token|secret|password|authorization)["']?\s*[:=]\s*["']?)([^"'\s,}]{4,})/gi,
        '$1[已遮掉]',
      )
  );
}

export interface Logger {
  info(event: string, data?: Record<string, unknown>): void;
  warn(event: string, data?: Record<string, unknown>): void;
  error(event: string, data?: Record<string, unknown>): void;
  /** 日誌檔的完整路徑 */
  readonly file: string;
}

/** 檔案超過大小就輪替：main.log → main.1.log → … → main.4.log，最多 5 份，最舊的刪掉 */
export function rotateIfNeeded(file: string, maxBytes = LOG_MAX_BYTES, maxFiles = LOG_MAX_FILES): boolean {
  let size: number;
  try {
    size = fs.statSync(file).size;
  } catch {
    return false;
  }
  if (size < maxBytes) return false;
  const ext = path.extname(file);
  const base = file.slice(0, -ext.length);
  const nth = (n: number) => `${base}.${n}${ext}`;
  fs.rmSync(nth(maxFiles - 1), { force: true });
  for (let n = maxFiles - 2; n >= 1; n--) {
    if (fs.existsSync(nth(n))) fs.renameSync(nth(n), nth(n + 1));
  }
  fs.renameSync(file, nth(1));
  return true;
}

/**
 * 建立日誌。每一行是一筆 JSON：{ 時間, 等級, 事件, 資料 }，整行寫入前會先遮掉敏感內容。
 * 呼叫端只能傳「可以記錄的」資料（不要傳對話內容、檔案內容、工具參數）。
 */
export function createLogger(
  dir: string,
  name: 'main' | 'agent',
  opts: { maxBytes?: number; maxFiles?: number } = {},
): Logger {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.log`);
  const write = (level: LogLevel, event: string, data?: Record<string, unknown>) => {
    try {
      rotateIfNeeded(file, opts.maxBytes, opts.maxFiles);
      const line = JSON.stringify({ t: new Date().toISOString(), level, event, ...(data ? { data } : {}) });
      fs.appendFileSync(file, redact(line) + '\n');
    } catch {
      // 日誌寫不進去不能讓程式當掉
    }
  };
  return {
    file,
    info: (e, d) => write('info', e, d),
    warn: (e, d) => write('warn', e, d),
    error: (e, d) => write('error', e, d),
  };
}
