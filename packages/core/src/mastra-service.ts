// Agent 的核心：用 Mastra 產生回答、管理對話紀錄、測試連線、提供者清單
// 規格：docs/05（Agent Loop）、06（LLM）、03 §2.3（threads、providers）、04（事件）
import path from 'node:path';
import fs from 'node:fs';
import { Mastra } from '@mastra/core';
import { Agent, type AgentExecutionOptions } from '@mastra/core/agent';
import { RequestContext } from '@mastra/core/request-context';
import { ToolSearchProcessor } from '@mastra/core/processors';
import {
  ModelRouterLanguageModel,
  PROVIDER_REGISTRY,
  getModelReasoningOptions,
  modelSupportsAttachments,
} from '@mastra/core/llm';
import { APICallError, wrapLanguageModel, type LanguageModelMiddleware } from 'ai';
import { noopLogger } from '@mastra/core/logger';
import { createTool } from '@mastra/core/tools';
import { Memory } from '@mastra/memory';
import { LibSQLStore } from '@mastra/libsql';
import { z } from 'zod';
import {
  attachmentUrl,
  protectCurrency,
  isCustomKind,
  OLLAMA_DEFAULT_URL,
  CONTEXT_TOKENS_RANGE,
  type AgentChatSendArgs,
  type AnswerTiming,
  type AttachmentInfo,
  type ChatEventBody,
  type Capability,
  type CatalogProvider,
  type LlmConfig,
  type ProviderTestResult,
  type ThreadMessage,
  type ThreadPart,
  type ThreadSummary,
  type SuspendedRun,
  type ThreadTask,
  type TaskCardInfo,
  DEFAULT_PERSONA,
  isCutReason,
} from '@projecta/shared';
import type { Resumer, Runner } from './chat-queue.js';
import {
  codeModeInstructions,
  createCodeTools,
  createFileTools,
  createSkillTools,
  createTaskTools,
  DENY_REASON,
  fileToolAsk,
  readFullText,
  renderPdfPages,
  SCANNED_PAGES_SHOWN,
  STOP_REASON,
  STOPPED_RESULT,
  taskToolAsk,
  type Describe,
  type ReadResult,
  type Reply,
  type TreeFilesystem,
} from '@projecta/tools';
import { truncateOutput } from '@mastra/core/workspace';
import {
  buildWorkspace,
  documentNote,
  imageNote,
  pageName,
  READ_MAX_TOKENS,
  READABLE_DIR,
  readableName,
  scannedNote,
  workspaceToolAsk,
  type FilesWorkspace,
} from './workspace.js';
import { approvalCard, askCard, Confirmations, describeWith, toolGuard } from './approval.js';
import { classifyError, maskSecrets, RESPONSE_BODY_MAX } from './errors.js';
import { shapeToolResults } from './tool-output.js';
import { RunningAnswers } from './running-answers.js';
import type { MainBridge } from './main-bridge.js';
import type { McpManager } from './mcp.js';
import { Translator, withoutImageData, type RunOutcome } from './translate.js';
import { RunTiming, type TimingState } from './run-timing.js';

/** 長期記憶最多幾個字（設定頁手動編輯的上限；模型自己記的不會這麼長） */
export const MEMORY_MAX_CHARS = 20_000;
/** MCP 工具超過這個數量就改用 Mastra 的工具搜尋（09 §14 決定 ②；之後可以調） */
export const TOOL_SEARCH_THRESHOLD = 20;

/**
 * 長期記憶（07 §6、09 §7 3b 決定 ①）：儲存和 updateWorkingMemory 工具用 Mastra 的，
 * 但每次附上的指示換成我們自己的——Mastra 預設是約 2,100 字的英文規則和英文範本（05「三層」：指示只放事實）
 */
class AssistantMemory extends Memory {
  protected override getWorkingMemoryToolInstruction({ data }: { data: string | null }): string {
    return [
      `你記得的事（這個使用者的長期記憶）：\n${data?.trim() || '（還沒有）'}`,
      '使用者告訴你關於他自己、之後用得到的事（例如住哪裡、偏好）時，用 updateWorkingMemory 記下來；傳入完整的條列（原本的加上新的）。',
    ].join('\n');
  }
}

/** 收尾只讀這個回答的訊息（技術驗證 41）：run 是第一段開始的時間（沒記到就讀整段）、segment 是這一段開始的時間 */
interface Since {
  run?: number;
  segment: number;
}

/** Mastra 存進資料庫前會拿掉的工具（工作記憶）：Agent 另外記在回答的 metadata，畫面才顯示得出來 */
const HIDDEN_BY_MASTRA = new Set(['updateWorkingMemory']);
/** 記在 metadata 的一步：放回時排在 after 那一步後面；沒有前一步時看前面有沒有文字 */
interface HiddenTool {
  toolCallId: string;
  toolName: string;
  args: unknown;
  result?: unknown;
  /** 串流裡前一個工具呼叫的 ID（任何工具） */
  after: string | null;
  /** 這一步之前已經有回答文字 */
  afterText: boolean;
}

/** 常用的提供者放最上面（06 §4） */
export const POPULAR = ['openai', 'anthropic', 'google', 'openrouter'] as const;

/** 建立 Agent 時的預設指示；每次回答都用 runInstructions 換掉（含個人檔案的角色設定，UI-10） */
const INSTRUCTIONS = DEFAULT_PERSONA;
const TITLE_INSTRUCTIONS =
  '根據使用者的第一則訊息，用繁體中文產生 4～12 個字的對話標題。只回標題本身，不要標點、引號或說明。';
/** 模型產生的標題超過這個長度就當作失敗（gemma 有時把回答當成標題，2026-11-30），改用第一則提問的開頭 */
export const TITLE_MAX = 30;
const STOPPED_MARK = '（已停止）';
/** Mastra 按停止時代替工具存的結果開頭（spikes/12） */
const ABORTED_PREFIX = 'Tool execution was aborted';
const MODELS_LOOKUP_MS = 5_000;
/**
 * 長對話退化的對策（2026-11-30，使用者回報 gemma 在 17 萬字的對話裡一直重複同一句）：都用 Mastra / AI SDK 原生的設定，不動伺服器
 * - 對話紀錄：Mastra 記憶的 messageHistory（指示＋紀錄＋這次的提問合計），超過就從最舊的開始不帶（紀錄不刪）；原本是預設的「最近 10 則」。
 *   只在「整理長對話」關掉時有用：打開時 Mastra 帶上所有還沒整理的訊息，不看這個數字（技術驗證 52）
 * - 輸出上限：重複時最多寫到這裡就停，不會一直佔用伺服器（OUTPUT_MAX_TOKENS）
 */
export const HISTORY_MAX_TOKENS = 80_000;

/**
 * 整理長對話：Mastra 原生的觀察記憶（技術驗證 52、UI-16，2026-12-09）。舊訊息累積到門檻時，模型把它們寫成重點筆記取代原文，
 * 長對話最前面講過的事不會被丟掉；伺服器回「太長」時也會自動整理後重送。
 * - 門檻用 Mastra 的預設值（訊息 30,000、筆記 40,000 token）：門檻只看這裡，每次請求帶的不會生效（技術驗證 52 E6）
 * - 整理用的模型是 auto：App 裡實測都是使用者選的模型和 Key（技術驗證 52 第三輪；mastra-service.test 固定住這個行為）
 * - failurePolicy 'continue'：整理失敗時照常回答（預設 'abort' 會讓回答直接結束、沒有錯誤，技術驗證 52 D7）
 * - maxRetries 2：預設 8 次時，整理一直失敗要卡約 4 分鐘才放棄（技術驗證 52 E2）
 * - continuationHints 關掉：不附「目前任務、建議回答」那兩段英文（指示只放必要的；第二輪 C 組關掉時一樣都會重新查）
 * 個人檔案關掉時，每次請求帶 observationalMemory: false（Mastra 原生的覆寫，技術驗證 52 E7）
 */
const OBSERVATIONAL_MEMORY = {
  observation: { failurePolicy: 'continue', maxRetries: 2, continuationHints: false },
  reflection: { failurePolicy: 'continue', maxRetries: 2, continuationHints: false },
} as const;
/** 每次回答的輸出上限。重複懲罰（frequencyPenalty 0.2）2026-12-09 拿掉：gemma 會把重複出現的數字換成阿拉伯文、全形等別的數字，連檔名都寫錯（技術驗證 54：有 9/20、沒有 0/20） */
export const OUTPUT_MAX_TOKENS = 16_384;

/**
 * 這次請求的對話紀錄預算（Mastra 記憶的 messageHistory.maxTokens，每次請求帶，Mastra 原生的覆寫）：
 * 使用者在設定填了模型的上下文長度（2026-12-08）就用它減掉一次回答的輸出上限；沒填用 80,000。
 * Mastra 的模型資料和 AI SDK 都沒有上下文長度，所以要使用者填
 */
export function historyBudget(llm: Pick<LlmConfig, 'contextTokens'>): number {
  return llm.contextTokens ? llm.contextTokens - OUTPUT_MAX_TOKENS : HISTORY_MAX_TOKENS;
}

export interface ServiceOptions {
  dataDir: string;
  /** 只有測試模式：多一個測試用工具（讓自動測試能觸發「步數上限」） */
  debugTools?: boolean;
}

// ---- 附件（07 §4.6、§4.9）：回答開始時放進 /附件，也放進這則使用者訊息（技術驗證 37） ----

type UserPart = { type: 'text'; text: string } | { type: 'image'; image: Uint8Array; mediaType: string };
const IMAGE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
const attr = (v: string) => v.replace(/"/g, '＂');
/** 存在對話紀錄裡的附件標記：開啟舊對話時從這裡還原附件小卡（getThread）；>內容</附件> 是附在訊息裡的文件內容 */
const ATTACHMENT_BLOCK =
  /^<附件 name="([^"]*)" file="([^"]*)" kind="(image|pdf|office|text)"(?: 說明="[^"]*")?(?:\/>|>[\s\S]*?<\/附件>)\n*/;

/**
 * 一個附件放進 /附件，回傳它在使用者訊息裡的樣子（07 §4.6、§4.9）：
 * - 圖片：標記＋圖片本身
 * - PDF、Office 檔、文字類：標記裡附讀檔工具一次讀得到的量（Mastra 的 truncateOutput，跟 read_file 同一個上限），全文在 /附件
 * - 掃描版 PDF（沒有文字）：每頁畫成圖片放進 /附件，標記＋前幾頁的圖片（技術驗證 39）
 * - 讀不到的：不放，標記的說明寫原因，回答照常進行
 */
async function placeAttachment(a: NonNullable<AgentChatSendArgs['attachments']>[number]): Promise<UserPart[]> {
  const head = `<附件 name="${attr(a.name)}" file="${attr(a.file)}" kind="${a.kind}" 說明="`;
  const unreadable = (reason: string): UserPart[] => [
    { type: 'text', text: `${head}${attr(`無法讀取：${reason}`)}"/>\n` },
  ];
  const dir = path.join(path.dirname(a.path), READABLE_DIR);
  const name = readableName(a.file);
  /**
   * 原始檔也放進 /附件（圖片、PDF、Office 檔；跟授權資料夾一樣，原始檔和文字都在樹裡，讀文件、讀表直接用樹裡的路徑）。
   * 用硬連結，不多佔磁碟；檔案系統不支援時複製
   */
  const placeOriginal = async () => {
    await fs.promises.mkdir(dir, { recursive: true });
    const dest = path.join(dir, a.file);
    await fs.promises.rm(dest, { force: true });
    await fs.promises.link(a.path, dest).catch(() => fs.promises.copyFile(a.path, dest));
  };
  if (a.kind === 'image') {
    if (!fs.existsSync(a.path)) return unreadable('檔案不見了');
    await placeOriginal();
    return [
      { type: 'text', text: `${head}${attr(imageNote(name))}"/>\n` },
      {
        type: 'image',
        image: new Uint8Array(await fs.promises.readFile(a.path)),
        mediaType: IMAGE_TYPES[path.extname(a.path).toLowerCase()] ?? 'image/png',
      },
    ];
  }
  // 壞掉的 PDF、Office 檔會直接丟錯（英文訊息），換成看得懂的原因
  const r: ReadResult = await readFullText(a.path).catch(() => ({ ok: false, reason: '檔案損壞或格式不正確' }));
  if (!r.ok && r.scanned) {
    const pages = (await renderPdfPages(a.path).catch(() => undefined))?.images;
    if (!pages?.length) return unreadable('這份 PDF 沒有文字，轉成圖片也失敗');
    await placeOriginal();
    for (const [i, png] of pages.entries()) await fs.promises.writeFile(path.join(dir, pageName(a.file, i + 1)), png);
    return [
      { type: 'text', text: `${head}${attr(scannedNote(a.file, pages.length))}"/>\n` },
      ...pages
        .slice(0, SCANNED_PAGES_SHOWN)
        .map((png): UserPart => ({ type: 'image', image: png, mediaType: 'image/png' })),
    ];
  }
  if (!r.ok) return unreadable(r.reason);
  // 文字類：/附件 裡的就是原始內容（同一個檔名）；PDF、Office 檔：原始檔＋讀出來的文字（.txt）
  if (a.kind === 'text') await fs.promises.mkdir(dir, { recursive: true });
  else await placeOriginal();
  await fs.promises.writeFile(path.join(dir, name), r.text);
  const shown = await truncateOutput(r.text, 0, READ_MAX_TOKENS, 'end');
  const note = documentNote(r.text.length, r.pages, name, shown !== r.text);
  // 內容裡如果剛好有結尾標記，換掉，避免把附件和使用者的話混在一起
  return [{ type: 'text', text: `${head}${attr(note)}">\n${shown.replace(/<\/附件>/g, '<\\/附件>')}\n</附件>\n` }];
}

/**
 * 這次的使用者訊息（07 §4.9，技術驗證 37）：附件不分大小、種類，都放進 /附件，也都放進這則訊息，
 * 模型不用自己決定要不要讀（對話有前文時 gemma 常常不讀，技術驗證 35～37）。存進對話紀錄，之後幾輪也看得到
 */
export async function buildUserInput(text: string, attachments: AgentChatSendArgs['attachments'] = []) {
  if (!attachments.length) return text;
  const content: UserPart[] = [];
  for (const a of attachments) content.push(...(await placeAttachment(a)));
  if (text.trim()) content.push({ type: 'text', text });
  return [{ role: 'user' as const, content }];
}

/** 從存下來的使用者訊息拆出附件標記和使用者真正打的字 */
export function splitAttachments(threadId: string, text: string): { text: string; attachments: AttachmentInfo[] } {
  const attachments: AttachmentInfo[] = [];
  let rest = text;
  for (let m = ATTACHMENT_BLOCK.exec(rest); m; m = ATTACHMENT_BLOCK.exec(rest)) {
    const [all, name = '', file = '', kind = 'text'] = m;
    attachments.push({
      name,
      kind: kind as AttachmentInfo['kind'],
      file,
      ...(kind === 'image' ? { url: attachmentUrl(threadId, file) } : {}),
    });
    rest = rest.slice(all.length);
  }
  return { text: rest, attachments };
}

/** Mastra 的模型設定：每次回答各自產生，Key 只存在這次回答（03 §4） */
export function modelConfig(llm: LlmConfig) {
  if (isCustomKind(llm.kind)) {
    const url = llm.url || (llm.kind === 'ollama' ? OLLAMA_DEFAULT_URL : '');
    return {
      id: `custom/${llm.model}` as const,
      url,
      apiKey: llm.apiKey || 'none',
      ...(llm.headers ? { headers: llm.headers } : {}),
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

/** 錯誤訊息裡要遮掉的值：API Key 和自訂 HTTP 標頭的值（標頭裡也可能放機密） */
function secretsOf(llm: LlmConfig): (string | undefined)[] {
  return [llm.apiKey, ...Object.values(llm.headers ?? {})];
}

/** 把 Mastra 的串流翻成事件（回答、測試連線共用）：遮掉機密；自訂網址的錯誤訊息會提到網址 */
function translatorFor(llm: LlmConfig): Translator {
  return new Translator({
    secrets: secretsOf(llm),
    ...(isCustomKind(llm.kind) ? { customUrl: llm.url ?? '' } : {}),
  });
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
      // 對話紀錄照「現在」的設定過濾（05「以最新的設定為準」）：看圖片關掉時，舊圖片也不送；資料庫裡的不動
      // 工具結果整理（tool-output.ts，2026-11-27）：MCP 的截圖、太長的結果不原封不動塞進請求
      transformParams: async ({ params }) => {
        const prompt = shapeToolResults(params.prompt, { vision: !!llm.vision });
        const next = { ...params, prompt: llm.vision ? prompt : withoutImages(prompt) };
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

type Prompt = Parameters<NonNullable<LanguageModelMiddleware['transformParams']>>[0]['params']['prompt'];
/**
 * 看圖片關掉時，拿掉使用者訊息裡的圖片（AI SDK 裡是 mediaType 為 image/* 的 file）：附件的圖片放在使用者訊息；
 * read_file 讀的圖片在 tool-output.ts 處理。附件標記是文字，會留著：模型知道那裡有一張圖，但看不到內容
 */
export function withoutImages(prompt: Prompt): Prompt {
  return prompt.map((m) => {
    if (m.role !== 'user') return m;
    const content = m.content.filter((p) => !(p.type === 'file' && p.mediaType.startsWith('image/')));
    return content.length === m.content.length
      ? m
      : { ...m, content: content.length ? content : [{ type: 'text' as const, text: '（圖片）' }] };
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

/**
 * 每次呼叫 LLM 附上的指示（不存進對話紀錄）：只放不會變的——角色、稱呼、助理的名字（05「三層」，2026-11-26）；
 * 唯一的例外是「看圖片」的設定（開或關都說一句）：模型對自己能不能看圖有既定認知，實測不會去查工具。
 * 已知限制：同一個對話裡先看過圖、再關掉，gemma 會相信對話紀錄而不是這句（放在問題前面也一樣，實測 2026-11-26）。
 * 授權資料夾由 Workspace 原生的掛載清單提供（09 §24）；行為的限制在程式和工具裡做，不寫成規則塞進這裡。
 * 每次都會變的（現在時間、這次的 Skill、任務卡）放在 runContext：指示在送給模型的最前面，一變伺服器的前綴快取就整段用不上（spikes/23）
 */
function runInstructions(
  nickname: string,
  vision: boolean,
  assistantName: string,
  persona: string | undefined,
  codeInstructions: string,
): string {
  // 角色設定（個人檔案可以改，UI-10；沒改過是預設）放最前面，接著 App 加的。
  // 合成一段：Mastra 的 instructions 給好幾段會變成好幾則 system 訊息，gemma 的樣板只把第一則放進系統區（spikes/13）
  const lines: string[] = [persona?.trim() || DEFAULT_PERSONA];
  // 稱呼寫清楚是使用者的：助理沒有名字時，gemma 會拿使用者的稱呼叫自己（2026-12-02）
  if (assistantName.trim()) lines.push(`你的名字是「${assistantName.trim()}」。`);
  if (nickname.trim()) lines.push(`請稱呼使用者「${nickname.trim()}」（這是使用者，不是你）。`);
  lines.push(
    vision ? '目前的設定可以看圖片。' : '目前的設定不能看圖片（使用者可以到設定頁「助理設定」打開「看圖片」）。',
  );
  // 計算（Code mode，技術驗證 62～64）：Mastra 產生的用法和 external_* 的型別，內容固定
  lines.push('', codeInstructions);
  return lines.join('\n');
}

/**
 * 這次才有的資訊（spikes/23）：用 Mastra 原生的 context（每次呼叫帶的額外訊息）送，排在舊對話後面、這次的提問前面，
 * 不存進對話紀錄；前面的指示和舊對話每次都一樣，伺服器的前綴快取用得到（實測快了將近 10 倍）。
 * 要用 user 角色：system 角色的訊息 Mastra 一律放到最前面
 */
function runContext(
  now: Date,
  skill?: { id: string; name: string },
  taskCard?: { name: string; prompt: string },
): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'full', timeStyle: 'short', timeZone: tz }).format(now);
  const lines = [`（App 附上的資訊，不是使用者說的）現在時間：${time}（時區 ${tz}）。`];
  // 使用者打 / 指定的 Skill：只有這次加一句（09 §17 決定 ① A，技術驗證 18：gemma 照做）
  if (skill)
    lines.push(`使用者這次指定了 Skill「${skill.name}」（${skill.id}）：請先用 skill 工具啟用它，照它的做法回答。`);
  // 任務卡（09 §19 決定 ⑤）：指令不放進提問（提問氣泡只放使用者補充的話），只有這次加一句
  if (taskCard) lines.push(`使用者這次執行任務「${taskCard.name}」，照這段指令做：\n${taskCard.prompt}`);
  return lines.join('\n');
}

/** 測試用工具：只有 AGENT_DEBUG 時才有，讓自動測試能觸發「步數上限」 */
const PING_TOOL = createTool({
  id: 'ping',
  description: '測試用：回傳 pong',
  inputSchema: z.object({}),
  execute: async () => ({ pong: true }),
});

type DbPart = {
  type: string;
  toolInvocation?: {
    toolCallId?: string;
    toolName?: string;
    state?: string;
    args?: unknown;
    result?: unknown;
    errorText?: string;
    /** 執行前的確認（Mastra 原生）：使用者拒絕時 state 是 output-denied，原因在這裡 */
    approval?: { approved?: boolean; reason?: string };
  };
  text?: string;
  reasoning?: string;
  details?: { text?: string }[];
  error?: { message?: string; statusCode?: number };
};
type DbMessage = {
  id: string;
  role: string;
  createdAt: Date | string;
  content: { parts?: DbPart[]; content?: string; metadata?: Record<string, unknown> };
};

/** requestContext 裡只放回答 ID（技術驗證 21 第 3 段：Mastra 暫停時會把 requestContext 整份存進資料庫，金鑰不能放進去） */
const RUN_ID = 'runId';
const runIdOf = (rc: RequestContext) => String(rc.get(RUN_ID) ?? '');

export class MastraService {
  readonly memory: AssistantMemory;
  private readonly debugTools: boolean;
  /**
   * 唯一的 Agent（09 §21）：註冊在 Mastra，暫停的狀態存在同一個資料庫（App 重開也接得回來）。
   * 模型和 Skill 每次依回答 ID 從 live 拿；工具、指示每次呼叫時帶（第一段和接回都一樣，依那個對話所屬個人檔案的設定）
   */
  private readonly assistant: Agent;
  /** 正在跑的這一段：模型（含金鑰，只在記憶體）、Skill */
  private readonly live = new Map<string, { model: unknown; skills: string[]; workspace?: FilesWorkspace }>();
  /** 回答的時間和結果（回答 ID → 記到一半的；暫停中也留著，回答結束時寫進回答的 metadata） */
  private readonly timings = new Map<string, RunTiming>();
  /** 正在回答的（App 被關掉時用來找出被打斷的回答，技術驗證 49） */
  private readonly running: RunningAnswers;
  /** 確認（09 §21）：要不要問、「一律允許」記在這裡 */
  readonly confirmations = new Confirmations();

  constructor(o: ServiceOptions) {
    fs.mkdirSync(o.dataDir, { recursive: true });
    // libsql 的檔案路徑用正斜線（技術驗證 #8）
    const url = 'file:' + path.join(o.dataDir, 'assistant.db').replace(/\\/g, '/');
    const storage = new LibSQLStore({ id: 'assistant', url });
    this.memory = new AssistantMemory({
      storage,
      options: {
        // emitEvent：「結束」會等標題存好才送出，畫面在結束後重讀清單就有標題（spikes/10）
        generateTitle: { emitEvent: true, instructions: TITLE_INSTRUCTIONS },
        // 長期記憶：每個個人檔案（resourceId）一份，所有對話共用；不用範本，就是一段中文條列
        workingMemory: { enabled: true, scope: 'resource', template: '' },
        // 對話紀錄的上限：只在整理長對話關掉時有用（打開時 Mastra 不看這個數字，技術驗證 52）
        messageHistory: { maxTokens: HISTORY_MAX_TOKENS },
        observationalMemory: OBSERVATIONAL_MEMORY,
      },
    });
    this.debugTools = !!o.debugTools;
    this.running = new RunningAnswers(path.join(o.dataDir, 'running-answers.json'));
    const agent = new Agent({
      id: 'assistant',
      name: 'assistant',
      instructions: INSTRUCTIONS,
      model: ({ requestContext }) => {
        const l = this.live.get(runIdOf(requestContext));
        if (!l) throw new Error('這次回答的設定不見了');
        return l.model as never;
      },
      // Skill（09 §17）：原樣使用 Mastra 的 skills（SKILL.md 路徑）；它自己附上清單和 skill / skill_read / skill_search 工具
      skills: ({ requestContext }) => this.live.get(runIdOf(requestContext))?.skills ?? [],
      // 本機檔案和附件（07 §3、§4.9、09 §24）：一個 Workspace，授權資料夾和 /附件 掛成一棵樹（Mastra 原生的檔案工具）
      workspace: ({ requestContext }) => this.live.get(runIdOf(requestContext))?.workspace,
      memory: this.memory,
    });
    // Mastra 自己的日誌會把整個請求（含對話內容）印到主控台，關掉（spikes/10 發現；註冊到 Mastra 後也一樣，技術驗證 21 P4）
    agent.__setLogger(noopLogger);
    this.assistant = new Mastra({ agents: { assistant: agent }, storage, logger: noopLogger }).getAgent('assistant');
  }

  /** 產生一次回答的第一段（交給 ChatQueue） */
  readonly runner: Runner<AgentChatSendArgs> = (ctx) => this.segment(ctx, null);
  /** 使用者回覆了確認：接回同一個回答（09 §21） */
  readonly resumer: Resumer<AgentChatSendArgs> = (ctx, r) => this.segment(ctx, r);

  /** 跑一段：第一段（resume 是 null）或接回。工具、模型、指示每次依 args 重建（App 重開後接回也一樣） */
  private async segment(
    { runId, args, threadId, signal, out }: Parameters<Runner<AgentChatSendArgs>>[0],
    resume: { toolCallId: string; reply: Reply } | null,
  ): Promise<RunOutcome> {
    const startedAt = Date.now();
    const { llm } = args;
    const t = translatorFor(llm);
    const providerOptions = reasoningOptions(llm);
    // 任務執行的新對話（09 §19）：先建好（固定標題、metadata 記任務），Mastra 自動產生的標題不會蓋掉（技術驗證 20）
    if (!resume && args.task && !(await this.memory.getThreadById({ threadId }))) {
      const { title, ...task } = args.task;
      await this.memory.createThread({ threadId, resourceId: args.resourceId, title, metadata: { task } });
    }
    // 回答的時間：照送給畫面的事件記（確認的決定也是）；App 重開後接回時，從對話 metadata 暫存的接著記
    const timing =
      this.timings.get(runId) ?? new RunTiming(resume ? await this.pendingTiming(threadId, runId) : undefined);
    this.timings.set(runId, timing);
    if (!resume) timing.state.startedAt = startedAt;
    // 收尾時只讀這個回答的訊息（技術驗證 41）：run 從第一段開始（含使用者那則）、segment 是這一段新增的
    const since = { run: timing.state.startedAt, segment: startedAt };
    const send = (body: ChatEventBody) => {
      timing.see(body);
      out(body);
    };
    // 記下執行中的工具（spikes/12：按停止時要等它們真的結束）
    const inflight = new Set<Promise<unknown>>();
    const realResults = new Map<string, unknown>();
    const track = <T>(toolCallId: string, p: Promise<T>): Promise<T> => {
      const tracked = p.then((r) => {
        realResults.set(toolCallId, r);
        return r;
      });
      inflight.add(tracked);
      tracked.then(
        () => inflight.delete(tracked),
        () => inflight.delete(tracked),
      );
      return tracked;
    };
    // MCP：只有這個個人檔案啟用的伺服器（07 §7.3）；同一套「等工具真的結束」
    const mcpTools = this.mcp?.toolsFor(args.mcpServers ?? [], { signal, track }, args.resourceId) ?? {};
    // 這次的附件放進 /附件（第一段才放；接回時已經在了）：要在建 Workspace 之前，/附件 才掛得上
    const start = resume ?? { input: await buildUserInput(args.text, args.attachments) };
    // 本機檔案和附件的 Workspace（09 §24）：授權資料夾、這段對話的 /附件；
    // 這次有 MCP 工具時加上 MCP 的工作資料夾 /MCP輸出（技術驗證 27）；都沒有就不掛
    const workspace = buildWorkspace({
      folders: args.folders ?? [],
      attachmentDir: path.join(args.appDataDir, 'attachments', threadId),
      ...(Object.keys(mcpTools).length && this.mcp?.workDir ? { mcpDir: this.mcp.workDir } : {}),
    });
    // App 的檔案工具（搬移、複製、刪除、讀文件）：用同一個 Workspace 的 filesystem
    const fileTools = workspace
      ? createFileTools({
          fs: workspace.filesystem as TreeFilesystem,
          signal,
          trash: async (paths) => {
            if (!this.bridge) throw new Error('無法使用資源回收筒');
            await this.bridge.request('files.trash', { paths, resourceId: args.resourceId });
          },
          track,
        })
      : {};
    // 計算（Code mode，技術驗證 62～64、68）：一直都有（說明固定在指示裡）；程式可以呼叫讀表、讀文件、讀文字檔和 Workspace 的列出、檔案資訊、搜尋，
    // 沒有 Workspace 時這些工具都說沒有可讀的
    const codeTools = await createCodeTools({
      signal,
      ...(workspace ? { workspace } : {}),
      ...('readDocument' in fileTools ? { readDocument: fileTools.readDocument } : {}),
    });
    // 提醒（07 §5.3）：保存和計時在 Main；附上送出訊息的個人檔案和對話
    const taskTools = createTaskTools({
      request: async (fn, a) => {
        if (!this.bridge) throw new Error('目前無法使用提醒');
        return this.bridge.request(fn, { ...a, resourceId: args.resourceId, threadId });
      },
    });
    // 從對話存成 Skill（09 §17 步驟 6）：一直都有；按「儲存」後用改好的內容經 Main 存，在這次回答的個人檔案啟用（09 §21 決定 ③）
    const skillTools = createSkillTools({
      request: async (fn, a) => {
        if (!this.bridge) throw new Error('目前無法存成 Skill');
        return this.bridge.request(fn, { ...a, resourceId: args.resourceId });
      },
    });
    // MCP 工具很多時（09 §14、spikes/15）：用 Mastra 的工具搜尋，MCP 工具不直接送，模型需要時「搜尋 → 載入 → 使用」；
    // 內建工具一直看得到。工具少時照舊直接送（不用多兩次往返）
    const searchMcp = Object.keys(mcpTools).length > TOOL_SEARCH_THRESHOLD;
    const tools = {
      ...fileTools,
      ...codeTools,
      ...taskTools,
      ...skillTools,
      ...(searchMcp ? {} : mcpTools),
      ...(this.debugTools ? { ping: PING_TOOL } : {}),
    };
    this.live.set(runId, {
      model: createModel(llm, this.onModelCall, startedAt),
      skills: args.skills ?? [],
      ...(workspace ? { workspace } : {}),
    });
    const requestContext = new RequestContext();
    requestContext.set(RUN_ID, runId);
    // 執行前要不要問、確認卡的等級和標題：全部的工具同一張表（07 §3.2）
    const describe = this.askFor(args.resourceId, threadId);
    const options = {
      // 回答 ID 就是 Mastra 的 runId：暫停後用它找回來、接回（技術驗證 21 A）
      runId,
      toolsets: { app: tools },
      requestContext,
      // 載入過的工具從對話紀錄判斷（storage: 'context'）：同一個對話載入過就不用再載，重開 App 後也還在
      // 可用工具清單（injectCatalog，2026-11-30）：指示裡附上 MCP 工具的名稱和短說明，模型才知道有哪些可以載入（不然它會以為不需要工具）
      ...(searchMcp
        ? {
            inputProcessors: [
              new ToolSearchProcessor({
                tools: mcpTools as never,
                search: { topK: 5 },
                storage: 'context',
                injectCatalog: true,
              }),
            ],
          }
        : {}),
      memory: {
        thread: threadId,
        resource: args.resourceId,
        options: {
          messageHistory: { maxTokens: historyBudget(llm) },
          ...(args.organizeOff ? { observationalMemory: false } : {}),
        },
      },
      instructions: runInstructions(
        args.nickname,
        llm.vision,
        args.assistantName,
        args.persona,
        await codeModeInstructions(),
      ),
      // 這次才有的（現在時間、Skill、任務卡）：放在舊對話後面，不讓最前面的指示每次都變（spikes/23）
      context: [{ role: 'user' as const, content: runContext(new Date(), args.skill, args.taskCard) }],
      maxSteps: args.maxSteps,
      // 每一步做完就存（Mastra 原生，技術驗證 49）：App 被關掉時，提問和做完的步驟不會不見
      savePerStep: true,
      abortSignal: signal,
      // 執行前的確認：Mastra 原生的（技術驗證 66）。要問的工具先停下來等使用者，允許才執行
      requireToolApproval: this.confirmations.gate(threadId, args.allow ?? [], describe),
      // 不能執行的工具呼叫在這裡擋（已經按了停止、舊版留下的確認卡按拒絕），全部的工具（含 Workspace 的）同一個地方
      hooks: { beforeToolCall: toolGuard(signal, describe) },
      // 工具一個一個執行：避免建資料夾和搬檔搶先後、同時出現兩張確認卡（spikes/12；暫停時下一個也不會先跑，技術驗證 21 P5）
      toolCallConcurrency: 1,
      modelSettings: { maxOutputTokens: OUTPUT_MAX_TOKENS },
      ...(providerOptions ? { providerOptions } : {}),
    };
    // 記「正在回答」：這一段結束就拿掉；App 被關掉時留著，重開後標「App 關掉時還沒回答完」（技術驗證 49）
    this.running.start({
      runId,
      threadId,
      resourceId: args.resourceId,
      text: args.text,
      ...(args.attachments?.length
        ? { attachments: args.attachments.map((a) => ({ name: a.name, kind: a.kind, file: a.file })) }
        : {}),
      at: new Date(startedAt).toISOString(),
    });
    let outcome: RunOutcome | undefined;
    try {
      const open = () => this.openStream(runId, threadId, args, start, options, t, describe, send);
      outcome = await this.drainSegment(
        runId,
        threadId,
        args,
        open,
        options,
        t,
        describe,
        since,
        send,
        inflight,
        realResults,
      );
      return outcome;
    } finally {
      this.running.end(runId);
      this.live.delete(runId);
      // 暫停中的回答留著，接回時接著記
      if (outcome?.state !== 'suspended') this.timings.delete(runId);
    }
  }

  /** 暫停時存在對話 metadata 的時間（App 重開後接回用） */
  private async pendingTiming(threadId: string, runId: string): Promise<TimingState | undefined> {
    const thread = await this.memory.getThreadById({ threadId });
    const saved = (thread?.metadata?.pendingTiming as Record<string, TimingState> | undefined)?.[runId];
    return saved?.steps ? saved : undefined;
  }
  /**
   * 這一段的串流：第一段是送出使用者那則；接回看暫停在哪一種（Mastra 的 listSuspendedRuns）：
   * 執行前的確認 → approveToolCall / declineToolCall（拒絕的原因交給模型；等的時候按停止也是拒絕，原因是「使用者已停止」）；
   * 工具執行中的卡（suspend）→ resumeStream 把回覆交給工具
   */
  private async openStream(
    runId: string,
    threadId: string,
    args: AgentChatSendArgs,
    /** 第一段：使用者那則（附件標記＋使用者的話）；接回：使用者的決定 */
    start: { input: Awaited<ReturnType<typeof buildUserInput>> } | { toolCallId: string; reply: Reply },
    options: Record<string, unknown>,
    t: Translator,
    describe: Describe,
    out: (body: ChatEventBody) => void,
  ) {
    if (!('reply' in start)) return this.assistant.stream(start.input, options as never);
    const { toolCallId, reply } = start;
    const { runs } = await this.assistant.listSuspendedRuns({ threadId, resourceId: args.resourceId });
    const call = runs.find((r) => r.runId === runId)?.toolCalls.find((c) => c.toolCallId === toolCallId);
    const toolName = String(call?.toolName ?? '');
    // 只有需確認等級的執行前確認接受「一律允許」；危險等級、工具執行中的卡當成只允許這一次
    const level = call?.requiresApproval ? (await describe(toolName, call.args))?.level : undefined;
    const decision = reply.decision === 'allowAlways' && level !== 'confirm' ? 'allow' : reply.decision;
    if (decision === 'allowAlways') this.confirmations.remember(threadId, toolName);
    // 「使用者已回覆」：實際的決定；停止不送（04 §7）
    if (decision !== 'stopped') {
      out({ type: 'userResponded', toolCallId, decision });
      if (decision !== 'deny') out({ type: 'state', state: 'usingTool' });
    }
    // 工具執行中的卡：把回覆交給工具（Mastra 再執行一次工具）。等的時候按了停止：工具不會再執行（beforeToolCall 擋下來），
    // MCP 伺服器上等答案的遠端工作在這裡取消
    if (!call?.requiresApproval) {
      if (decision === 'stopped') this.mcp?.cancelParked(call?.suspendPayload, args.resourceId);
      return this.assistant.resumeStream({ ...reply, decision }, { ...options, toolCallId } as never);
    }
    if (decision === 'allow' || decision === 'allowAlways')
      return this.assistant.approveToolCall({ ...options, runId, toolCallId } as never);
    t.declineReason = decision === 'stopped' ? STOP_REASON : DENY_REASON;
    return this.assistant.declineToolCall({ ...options, runId, toolCallId, reason: t.declineReason } as never);
  }

  /**
   * 執行前要不要問、確認卡的等級和標題：全部的工具同一個地方（07 §3.2），從工具名稱＋參數算出來，不另外存
   * （App 重開後還原確認卡也用這個）。檔案、Workspace 的寫入、取消提醒、權限是「詢問」的 MCP 工具；其他的不問
   */
  private askFor(resourceId: string, threadId: string): Describe {
    const request = async (fn: string, a: Record<string, unknown>) => {
      if (!this.bridge) throw new Error('目前無法使用提醒');
      return this.bridge.request(fn, { ...a, resourceId, threadId });
    };
    return describeWith([
      fileToolAsk,
      workspaceToolAsk,
      taskToolAsk(request),
      ...(this.mcp ? [this.mcp.ask(resourceId)] : []),
    ]);
  }

  /** 跑這一段的串流、收尾（停止時等工具真的做完、存好的訊息修正）；回傳這一段怎麼結束 */
  private async drainSegment(
    runId: string,
    threadId: string,
    args: AgentChatSendArgs,
    open: () => Promise<{ fullStream: AsyncIterable<unknown> }>,
    options: Record<string, unknown>,
    t: Translator,
    describe: Describe,
    since: Since,
    out: (body: ChatEventBody) => void,
    inflight: Set<Promise<unknown>>,
    realResults: Map<string, unknown>,
  ): Promise<RunOutcome> {
    const stream = await open();
    const abortedCalls = new Set<string>();
    // 這一步已經收到的思考（按停止時，Mastra 不會存只有思考、還沒有文字的回答）
    let stepReasoning = '';
    // Mastra 不會存的工具（記憶）：記下來，回答結束後寫進 metadata
    const hidden: HiddenTool[] = [];
    let lastToolCall: string | null = null;
    let sawText = false;
    for await (const chunk of stream.fullStream) {
      const c = chunk as {
        type: string;
        payload?: { toolCallId?: string; toolName?: string; args?: unknown; result?: unknown; text?: string };
      };
      if (c.type === 'step-start') stepReasoning = '';
      if (c.type === 'reasoning-delta') stepReasoning += String(c.payload?.text ?? '');
      if (c.type === 'text-delta' && c.payload?.text) sawText = true;
      if (c.type === 'tool-call') {
        const id = String(c.payload?.toolCallId ?? '');
        if (HIDDEN_BY_MASTRA.has(String(c.payload?.toolName)))
          hidden.push({
            toolCallId: id,
            toolName: String(c.payload?.toolName),
            args: c.payload?.args ?? {},
            after: lastToolCall,
            afterText: sawText,
          });
        lastToolCall = id;
      }
      if (c.type === 'tool-result') {
        const h = hidden.find((x) => x.toolCallId === String(c.payload?.toolCallId));
        if (h) h.result = c.payload?.result;
      }
      if (
        c.type === 'tool-result' &&
        typeof c.payload?.result === 'string' &&
        c.payload.result.startsWith(ABORTED_PREFIX)
      )
        abortedCalls.add(String(c.payload.toolCallId));
      if (c.type === 'step-finish') this.onStepFinish?.(stepFinishInfo(chunk));
      // 執行前要問使用者：卡片的等級、標題從工具呼叫算出來
      if (c.type === 'tool-call-approval') {
        const call = { toolName: c.payload?.toolName, args: c.payload?.args };
        const ask = await describe(String(call.toolName ?? ''), call.args);
        for (const body of t.ask(String(c.payload?.toolCallId ?? ''), askCard(ask, call))) out(body);
      }
      for (const body of t.push(chunk as never)) {
        if (body.type === 'organize') this.onOrganize?.(body.phase);
        out(body);
      }
    }
    // 按停止時：Mastra 不等工具結束就結束串流；等工具真的做完，再把真正做到哪裡送給畫面
    await Promise.allSettled([...inflight]);
    for (const id of abortedCalls)
      if (realResults.has(id)) out({ type: 'toolResult', toolCallId: id, result: realResults.get(id), isError: false });
    let outcome = t.outcome();
    // 整理之前的對話時按停止：Mastra 直接結束串流，不送 abort（技術驗證 52 E3），一樣算「已停止」
    if ((options.abortSignal as AbortSignal | undefined)?.aborted && outcome.state === 'done')
      outcome = { state: 'stopped', reason: 'stopped', ...(outcome.usage ? { usage: outcome.usage } : {}) };
    // 收尾出錯不影響已經完成的回答（只記錯誤種類）
    return this.afterRun(runId, threadId, args, outcome, since, realResults, abortedCalls, stepReasoning, hidden).catch(
      (err: unknown) => {
        this.onError?.(err);
        return outcome;
      },
    );
  }

  /** 資料庫裡暫停中的回答（Mastra 的 listSuspendedRuns）：停在哪一個工具呼叫 */
  private async parked() {
    const { runs } = await this.assistant.listSuspendedRuns();
    return runs.flatMap((r) => {
      const call = r.toolCalls[0];
      if (!call?.toolCallId || !r.threadId || !r.resourceId) return [];
      const ids = { runId: r.runId, threadId: r.threadId, resourceId: r.resourceId, toolCallId: call.toolCallId };
      return [{ ...ids, call, suspendedAt: new Date(r.suspendedAt).toISOString() }];
    });
  }

  /**
   * 暫停中的回答是哪些（只有 ID）：Agent 啟動時放回佇列用（09 §21 決定 ④）。
   * 不算確認卡：那時 MCP 設定還沒送來、Main 也還不能回答請求
   */
  async parkedRuns(): Promise<Pick<SuspendedRun, 'runId' | 'threadId' | 'resourceId' | 'toolCallId'>[]> {
    return (await this.parked()).map(({ runId, threadId, resourceId, toolCallId }) => ({
      runId,
      threadId,
      resourceId,
      toolCallId,
    }));
  }

  /**
   * 暫停中、等使用者確認的回答，含確認卡要的內容（Main 用它還原確認卡，09 §21 決定 ④）。
   * 執行前的確認：卡片從工具呼叫算（要 MCP 設定、Main 查提醒）；工具執行中的卡：暫停時存的（suspendPayload）
   */
  async suspendedRuns(): Promise<SuspendedRun[]> {
    return Promise.all(
      (await this.parked()).map(async ({ call, ...r }): Promise<SuspendedRun> => {
        const card = call.requiresApproval
          ? askCard(await this.askFor(r.resourceId, r.threadId)(String(call.toolName ?? ''), call.args), call)
          : approvalCard(call.suspendPayload, call);
        return { ...r, ...card };
      }),
    );
  }
  /** MCP 伺服器的連線（agent-main 設定） */
  mcp?: McpManager;
  /** 向 Main 發請求（agent-main 設定） */
  bridge?: MainBridge;

  /** 收尾出錯時記日誌（agent-main 設定） */
  onError?: (err: unknown) => void;
  /** 每次呼叫模型的計時和大小（agent.log，只有數字） */
  onModelCall?: (t: ModelCallTiming) => void;
  /** 每一步結束：結束原因、伺服器原始的原因、token 數（agent.log，不含內容；技術驗證 51） */
  onStepFinish?: (info: StepFinishInfo) => void;
  /** 整理之前的對話開始、結束、失敗（agent.log；技術驗證 52） */
  onOrganize?: (phase: 'start' | 'end' | 'failed') => void;

  /**
   * 收尾要的訊息：只讀 from 之後的（Mastra 原生的 dateRange，在資料庫篩選，技術驗證 41）。
   * 沒有 from（改版前就暫停的回答，暫存裡沒記開始時間）讀整段
   */
  private async messagesSince(threadId: string, resourceId: string, from?: number) {
    const { messages } = await this.memory.recall({
      threadId,
      resourceId,
      perPage: false,
      ...(from !== undefined ? { filter: { dateRange: { start: new Date(from) } } } : {}),
    });
    return messages as unknown as DbMessage[];
  }

  /**
   * 回答結束後（只動「這次」新增的訊息）：
   * - 錯誤：Mastra 會把原始錯誤（含回應內容，可能有 Key）存進資料庫 → 只留分類需要的欄位，並遮掉 Key（03 §4「不寫檔」）
   * - 停止：部分回答標「（已停止）」
   * - 記下最後一則回答的開頭、模型、第一則提問（標題還沒產生時的暫用標題），給側欄清單用
   */
  private async afterRun(
    runId: string,
    threadId: string,
    args: AgentChatSendArgs,
    outcome: RunOutcome,
    since: Since,
    realResults: Map<string, unknown>,
    abortedCalls: Set<string>,
    stepReasoning: string,
    hidden: HiddenTool[],
  ): Promise<RunOutcome> {
    const thread = await this.memory.getThreadById({ threadId });
    if (!thread) return outcome;
    const stopped = outcome.state === 'stopped';
    const suspended = outcome.state === 'suspended';
    // 思考中按停止、Mastra 什麼回答都沒存：把已經收到的思考存成一則回答，標「（已停止）」（05：已經顯示的都要保留）
    if (stopped && stepReasoning.trim()) {
      const saved = await this.messagesSince(threadId, args.resourceId, since.segment);
      if (!saved.some((m) => m.role === 'assistant'))
        await this.memory.saveMessages({
          messages: [
            {
              id: crypto.randomUUID(),
              role: 'assistant',
              createdAt: new Date(),
              threadId,
              resourceId: args.resourceId,
              content: {
                format: 2,
                // 只存思考；「（已停止）」和 stopped 由下面原本的收尾步驟標上（跟一般停止同一套）
                parts: [
                  { type: 'reasoning', reasoning: stepReasoning, details: [{ type: 'text', text: stepReasoning }] },
                ],
              },
            },
          ] as never,
        });
    }
    // 這個回答的訊息（從第一段開始，含使用者那則）；這一段新增的回答用時間分出來
    const all = await this.messagesSince(threadId, args.resourceId, since.run);
    const secrets = secretsOf(args.llm);
    const mine = all.filter((m) => m.role === 'assistant' && new Date(m.createdAt).getTime() >= since.segment);
    const fixes = new Map<string, DbMessage['content']>();
    // 按停止時被 Mastra 記成「已中斷」的工具：換成工具真正的結果（例如「已搬 2 個，剩 2 個」）
    for (const m of mine) {
      const parts = m.content.parts ?? [];
      if (!parts.some((p) => p.type === 'tool-invocation' && abortedCalls.has(String(p.toolInvocation?.toolCallId))))
        continue;
      fixes.set(m.id, {
        ...m.content,
        parts: parts.map((p) => {
          const id = String(p.toolInvocation?.toolCallId);
          return p.type === 'tool-invocation' && abortedCalls.has(id) && realResults.has(id)
            ? { ...p, toolInvocation: { ...p.toolInvocation, result: realResults.get(id) } }
            : p;
        }),
      });
    }
    for (const m of mine) {
      if (!(m.content.parts ?? []).some((p) => p.type === 'error')) continue;
      const parts = ((fixes.get(m.id) ?? m.content).parts ?? []).map((p) => {
        if (p.type !== 'error' || !p.error) return p;
        const e = p.error as { name?: string; message?: string; statusCode?: number };
        return {
          type: 'error',
          error: { name: e.name, statusCode: e.statusCode, message: maskSecrets(String(e.message ?? ''), secrets) },
        } as DbPart;
      });
      fixes.set(m.id, { ...m.content, parts });
    }
    // 回答 ID：暫停前、接回後 Mastra 各存一則，開啟對話時靠它合成一則（09 §21 決定 ⑤）。
    // 標在「最後一則提問之後、還沒標的回答」：暫停那一段的回答 Mastra 稍晚才存，要到接回那一段收尾時才標得到（同一個對話一次只跑一個回答）
    const lastUser = all.map((m) => m.role).lastIndexOf('user');
    // 做完了，但整個回答（含暫停前那一段）一個字都沒寫：只有思考或工具，畫面要說「模型沒有寫出回答 · 繼續」（技術驗證 51）
    if (
      outcome.state === 'done' &&
      outcome.reason === 'complete' &&
      !all
        .slice(lastUser + 1)
        .some((m) => m.role === 'assistant' && (m.content.parts ?? []).some((p) => p.type === 'text' && p.text?.trim()))
    )
      outcome = { ...outcome, reason: 'noAnswer' };
    for (const m of all.slice(lastUser + 1)) {
      if (m.role !== 'assistant' || m.content.metadata?.runId) continue;
      const base = fixes.get(m.id) ?? m.content;
      fixes.set(m.id, { ...base, metadata: { ...base.metadata, runId } });
    }
    const last = mine.at(-1);
    // Mastra 沒存的工具（記憶）：記在這次最後一則回答的 metadata，開啟對話時放回去（模型看不到 metadata）
    if (hidden.length && last) {
      const base = fixes.get(last.id) ?? last.content;
      fixes.set(last.id, { ...base, metadata: { ...base.metadata, hiddenTools: hidden } });
    }
    // 任務卡（09 §19 決定 ⑤）：記在這次的回答上，開啟對話時回答最上面一行「執行任務：名稱 ›」
    if (args.taskCard && last) {
      const base = fixes.get(last.id) ?? last.content;
      fixes.set(last.id, { ...base, metadata: { ...base.metadata, taskCard: args.taskCard } });
    }
    // 回答的時間和結果：回答結束時記在這個回答最後一則上（暫停中先不寫，存在對話 metadata，見下面）。
    // 跟回答 ID 一樣看「最後一則提問之後」：暫停中按停止時，暫停那一段的回答在這一段開始前就存好了，不算這一段新增的
    const timing = this.timings.get(runId);
    const runLast = all
      .slice(lastUser + 1)
      .filter((m) => m.role === 'assistant')
      .at(-1);
    if (!suspended && timing && runLast) {
      const base = fixes.get(runLast.id) ?? runLast.content;
      const r = outcome.state === 'done' ? outcome.reason : undefined;
      const tm: AnswerTiming = timing.result(isCutReason(r) ? r : undefined);
      fixes.set(runLast.id, { ...base, metadata: { ...base.metadata, timing: tm } });
    }
    if (stopped && last) {
      const parts = [...((fixes.get(last.id) ?? last.content).parts ?? [])];
      const i = parts.map((p) => p.type).lastIndexOf('text');
      if (i >= 0) parts[i] = { ...parts[i]!, text: (parts[i]!.text ?? '') + STOPPED_MARK };
      else parts.push({ type: 'text', text: STOPPED_MARK });
      const base = fixes.get(last.id) ?? last.content;
      fixes.set(last.id, {
        ...base,
        parts,
        content: (last.content.content ?? '') + STOPPED_MARK,
        metadata: { ...base.metadata, stopped: true },
      });
    }
    if (fixes.size)
      await this.memory.updateMessages({
        messages: [...fixes].map(([id, content]) => ({ id, content: content as never })),
      });
    const lastAnswer = [...all].reverse().find((m) => m.role === 'assistant');
    const meta = thread.metadata ?? {};
    // 這個回答沒有回答（例如一開始就出錯）：留著上一次的
    const preview = lastAnswer
      ? plainText(textOf(lastAnswer).replace(STOPPED_MARK, '')).slice(0, 80)
      : String(meta.preview ?? '');
    // 暫停中的回答記到一半的時間：存在對話 metadata（App 重開後接回用）；回答結束就拿掉
    const pending = { ...((meta.pendingTiming as Record<string, TimingState> | undefined) ?? {}) };
    if (suspended && timing) pending[runId] = timing.state;
    else delete pending[runId];
    // Mastra 存對話 metadata 是合併（不是取代）：一定要寫這個欄位，拿掉的才會真的拿掉
    await this.memory.updateThread({
      id: threadId,
      title: thread.title ?? '',
      metadata: {
        ...meta,
        pendingTiming: pending,
        preview,
        // 提問一定有文字（Main、Agent 都擋掉只有附件的，10 §6.4）
        firstText: meta.firstText ?? args.text.slice(0, 40),
        provider: meta.provider ?? args.llm.providerName,
        model: meta.model ?? args.llm.model,
      },
    });
    return outcome;
  }

  // ---- 長期記憶（07 §6.2）：設定頁查看、修改、清除；作用在送出請求那個個人檔案 ----

  async getMemory(resourceId: string): Promise<string> {
    // 記憶的範圍是個人檔案（resource），對話 ID 不影響，Mastra 的參數一定要給所以給空字串
    return ((await this.memory.getWorkingMemory({ threadId: '', resourceId })) ?? '').trim();
  }

  async updateMemory(resourceId: string, text: string): Promise<void> {
    if (text.length > MEMORY_MAX_CHARS) throw new Error(`記憶最多 ${MEMORY_MAX_CHARS.toLocaleString()} 個字`);
    await this.memory.updateWorkingMemory({ threadId: '', resourceId, workingMemory: text.trim() });
  }

  // ---- 對話紀錄（03 §2.3） ----

  private async owned(threadId: string, resourceId: string) {
    const t = await this.memory.getThreadById({ threadId });
    if (!t || t.resourceId !== resourceId) throw new Error('找不到這個對話');
    return t;
  }

  async listThreads(resourceId: string): Promise<ThreadSummary[]> {
    const r = await this.memory.listThreads({
      filter: { resourceId },
      perPage: false,
      orderBy: { field: 'updatedAt', direction: 'DESC' },
    });
    return r.threads.map((t) => {
      const m = (t.metadata ?? {}) as Record<string, unknown>;
      return {
        id: t.id,
        title: (m.titlePinned || (t.title ?? '').length <= TITLE_MAX ? t.title : '') || String(m.firstText ?? ''),
        createdAt: new Date(t.createdAt).toISOString(),
        updatedAt: new Date(t.updatedAt).toISOString(),
        // 2026-11-26 之前存的開頭可能還有數學寫法（之後存的時候已經拿掉了），顯示時再拿一次
        preview: withoutMath(String(m.preview ?? '')).trim(),
        ...(m.provider ? { provider: String(m.provider) } : {}),
        ...(m.model ? { model: String(m.model) } : {}),
        ...(m.task && typeof m.task === 'object' ? { task: m.task as ThreadTask } : {}),
      };
    });
  }

  async getThread(threadId: string, resourceId: string): Promise<ThreadMessage[]> {
    await this.owned(threadId, resourceId);
    const { messages } = await this.memory.recall({ threadId, resourceId, perPage: false });
    const shown = (messages as unknown as DbMessage[]).filter((m) => m.role === 'user' || m.role === 'assistant');
    // 同一個回答（暫停前、接回後 Mastra 各存一則）：用回答 ID 對起來，合成一則顯示（09 §21 決定 ⑤）
    const runIds = shown.map((m) => (m.role === 'assistant' ? String(m.content.metadata?.runId ?? '') : ''));
    const list = mergeSameRun(
      shown.map((m) => {
        const parts = m.content.parts ?? [];
        const stopped = m.content.metadata?.stopped === true;
        const err = parts.find((p) => p.type === 'error')?.error;
        const reasoning = parts
          .filter((p) => p.type === 'reasoning')
          .map((p) => p.reasoning ?? p.details?.map((d) => d.text ?? '').join('') ?? p.text ?? '')
          .join('');
        const att = m.role === 'user' ? splitAttachments(threadId, textOf(m)) : undefined;
        const msg: ThreadMessage = {
          id: m.id,
          role: m.role as 'user' | 'assistant',
          text: att ? att.text : stopped ? textOf(m).replace(STOPPED_MARK, '') : textOf(m),
          createdAt: new Date(m.createdAt).toISOString(),
        };
        if (att?.attachments.length) msg.attachments = att.attachments;
        if (reasoning) msg.reasoning = reasoning;
        if (stopped) msg.stopped = true;
        const tc = m.content.metadata?.taskCard as TaskCardInfo | undefined;
        if (m.role === 'assistant' && tc?.name) msg.taskCard = tc;
        const tm = m.content.metadata?.timing as AnswerTiming | undefined;
        if (m.role === 'assistant' && tm) msg.timing = tm;
        // 有工具時，照順序列出文字、思考、工具（10 §2）
        const hiddenTools = (m.content.metadata?.hiddenTools ?? []) as HiddenTool[];
        if (m.role === 'assistant' && (parts.some((p) => p.type === 'tool-invocation') || hiddenTools.length)) {
          const ordered: ThreadPart[] = [];
          for (const p of parts) {
            if (p.type === 'text' && p.text)
              ordered.push({ type: 'text', text: stopped ? p.text.replace(STOPPED_MARK, '') : p.text });
            else if (p.type === 'reasoning')
              ordered.push({
                type: 'reasoning',
                text: p.reasoning ?? p.details?.map((d) => d.text ?? '').join('') ?? '',
              });
            else if (p.type === 'tool-invocation' && p.toolInvocation) {
              const ti = p.toolInvocation;
              // 工具失敗（找不到工具、丟出錯誤）Mastra 存成 output-error＋errorText，跟串流時的 tool-error 一樣算失敗
              const failed = ti.state === 'output-error';
              // 使用者拒絕（Mastra 存成 output-denied＋原因）：那一步是失敗，原因就是給模型的那句；
              // 等確認時按停止的是「已停止」（跟回答當下送給畫面的一樣，translate.ts）
              const denied = ti.state === 'output-denied' ? (ti.approval?.reason ?? '') : null;
              const result =
                denied !== null
                  ? denied === STOP_REASON
                    ? STOPPED_RESULT
                    : denied
                  : failed
                    ? (ti.errorText ?? ti.result)
                    : withoutImageData(ti.result);
              const isError = failed || (denied !== null && denied !== STOP_REASON);
              ordered.push({
                type: 'tool',
                toolCallId: String(ti.toolCallId ?? ''),
                toolName: String(ti.toolName ?? ''),
                args: ti.args ?? {},
                result,
                isError,
              });
            }
          }
          // Mastra 沒存的工具放回原本的位置：前一個工具後面；沒有前一個時，看它之前有沒有文字
          for (const h of hiddenTools) {
            const part: ThreadPart = {
              type: 'tool',
              toolCallId: h.toolCallId,
              toolName: h.toolName,
              args: h.args,
              ...(h.result !== undefined ? { result: h.result } : {}),
              isError: false,
            };
            const prev = h.after ? ordered.findIndex((x) => x.type === 'tool' && x.toolCallId === h.after) : -1;
            const firstText = ordered.findIndex((x) => x.type === 'text');
            const lead = ordered.findIndex((x) => x.type !== 'reasoning');
            const at =
              prev >= 0 ? prev + 1 : h.afterText && firstText >= 0 ? firstText + 1 : lead >= 0 ? lead : ordered.length;
            ordered.splice(at, 0, part);
          }
          msg.parts = ordered.filter((x) => x.type !== 'text' || x.text.trim());
        }
        if (err && tm?.reason !== 'length') {
          const c = classifyError(err);
          msg.error = { category: c.category, message: c.message };
        }
        return msg;
      }),
      runIds,
    );
    // 被打斷的回答（App 被關掉時還沒回答完，技術驗證 49）：接在最後，畫面顯示「App 關掉時還沒回答完 · 重試」
    const cut: ThreadMessage[] = this.running.interruptedIn(threadId).map((r) => ({
      id: `interrupted-${r.runId}`,
      role: 'assistant',
      text: '',
      createdAt: r.at,
      interrupted: { text: r.text, ...(r.attachments?.length ? { attachments: r.attachments } : {}) },
    }));
    return [...list, ...cut];
  }

  async deleteThread(threadId: string, resourceId: string): Promise<void> {
    this.confirmations.forgetThread(threadId);
    this.running.forgetThread(threadId);
    await this.owned(threadId, resourceId);
    await this.memory.deleteThread(threadId);
  }

  async renameThread(threadId: string, resourceId: string, title: string): Promise<void> {
    if (!title.trim()) throw new Error('標題不能空白');
    const t = await this.owned(threadId, resourceId);
    await this.memory.updateThread({
      id: threadId,
      title: title.trim(),
      metadata: { ...(t.metadata ?? {}), titlePinned: true },
    });
  }

  // ---- LLM 提供者（06） ----

  /** 測試連線：送一個很短的請求；自訂網址順便查 <網址>/models（09 §6 決定 ②） */
  async testProvider(llm: LlmConfig): Promise<ProviderTestResult> {
    const t0 = Date.now();
    const server = isCustomKind(llm.kind) ? await listServerModels(llm) : undefined;
    const models = server?.ids;
    const probeModel = pickTestModel(llm, models);
    if (!probeModel)
      return { ok: false, ms: 0, category: 'modelConfig', message: '查不到伺服器上的模型，請自己輸入模型名稱' };
    const agent = new Agent({
      id: 'test',
      name: 'test',
      instructions: '只回覆 OK',
      model: createModel({ ...llm, model: probeModel }),
    });
    agent.__setLogger(noopLogger);
    const t = translatorFor(llm);
    let error: { category: string; message: string } | undefined;
    try {
      const s = await agent.stream('OK', {
        maxSteps: 1,
        modelSettings: { maxOutputTokens: 16 },
        abortSignal: AbortSignal.timeout(20_000),
      });
      for await (const c of s.fullStream)
        for (const e of t.push(c as never))
          if (e.type === 'error') error = { category: e.category, message: e.message };
    } catch (err) {
      const c = classifyError(err, { secrets: secretsOf(llm) });
      error = { category: c.category, message: c.message };
    }
    const ms = Date.now() - t0;
    return {
      ok: !error,
      ms,
      ...(error ?? {}),
      ...(models ? { models } : {}),
      ...(server?.context ? { modelContext: server.context } : {}),
    };
  }

  /** 提供者和模型清單（06 §5），從 Mastra 內建資料讀 */
  catalog(): CatalogProvider[] {
    const reg = PROVIDER_REGISTRY as unknown as Record<
      string,
      { name: string; models: string[]; modelReleaseDates?: Record<string, string>; deprecatedModels?: string[] }
    >;
    const cap = (v: boolean | undefined): Capability => (v === undefined ? 'unknown' : v ? 'yes' : 'no');
    const list: CatalogProvider[] = Object.entries(reg).map(([id, p]) => ({
      id,
      name: p.name,
      popular: (POPULAR as readonly string[]).includes(id),
      custom: false,
      models: p.models.map((m) => {
        const r = getModelReasoningOptions(`${id}/${m}`);
        const date = p.modelReleaseDates?.[m];
        return {
          id: m,
          vision: cap(modelSupportsAttachments(`${id}/${m}`)),
          reasoning: r === undefined ? 'unknown' : r.length ? 'yes' : 'no',
          ...(date ? { releaseDate: date } : {}),
          // 提供者已停用的模型（Mastra 模型資料的 deprecatedModels，2026-12-08）
          ...(p.deprecatedModels?.includes(m) ? { deprecated: true } : {}),
        };
      }),
    }));
    list.push(
      { id: 'ollama', name: 'Ollama', popular: true, custom: true, defaultUrl: OLLAMA_DEFAULT_URL, models: [] },
      { id: 'openai-compatible', name: 'OpenAI 相容（自訂網址）', popular: true, custom: true, models: [] },
    );
    const order = [...POPULAR, 'ollama', 'openai-compatible'] as string[];
    return list.sort((a, b) => {
      const ia = order.indexOf(a.id),
        ib = order.indexOf(b.id);
      if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
      return a.name.localeCompare(b.name);
    });
  }
}

/** 常用提供者測試連線用的便宜模型（pickTestModel） */
const TEST_MODELS: Record<string, string> = {
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-haiku-4-5',
  google: 'gemini-2.5-flash',
  openrouter: 'openai/gpt-4.1-mini',
};
/**
 * 連續兩則回答是同一個回答 ID（暫停等確認前、接回後 Mastra 各存一則，09 §21 決定 ⑤）：合成一則。
 * 照順序接起來（文字、思考、步驟）；id、時間、停止、錯誤用後面那則（畫面的「結束」提示接在最後那則）；任務卡用前面那則
 */
export function mergeSameRun(msgs: ThreadMessage[], runIds: string[]): ThreadMessage[] {
  const out: ThreadMessage[] = [];
  const outRun: string[] = [];
  const partsOf = (m: ThreadMessage): ThreadPart[] =>
    m.parts ?? [
      ...(m.reasoning ? [{ type: 'reasoning' as const, text: m.reasoning }] : []),
      ...(m.text ? [{ type: 'text' as const, text: m.text }] : []),
    ];
  msgs.forEach((m, i) => {
    const run = runIds[i] ?? '';
    const prev = out.at(-1);
    if (!prev || !run || prev.role !== 'assistant' || m.role !== 'assistant' || outRun.at(-1) !== run) {
      out.push(m);
      outRun.push(run);
      return;
    }
    const merged: ThreadMessage = {
      ...m,
      text: [prev.text, m.text].filter((x) => x.trim()).join('\n\n'),
      ...(prev.reasoning || m.reasoning ? { reasoning: (prev.reasoning ?? '') + (m.reasoning ?? '') } : {}),
      ...(prev.parts || m.parts ? { parts: [...partsOf(prev), ...partsOf(m)] } : {}),
      ...((prev.taskCard ?? m.taskCard) ? { taskCard: (prev.taskCard ?? m.taskCard)! } : {}),
    };
    out[out.length - 1] = merged;
  });
  return out;
}

/** 測試連線用哪個模型：已選的 → 伺服器上的第一個 → 常用提供者的便宜模型 → 清單上第一個（設定精靈先測試、後選模型） */
export function pickTestModel(llm: LlmConfig, serverModels?: string[]): string {
  if (llm.model) return llm.model;
  if (serverModels?.[0]) return serverModels[0];
  if (isCustomKind(llm.kind)) return '';
  const list = (PROVIDER_REGISTRY as unknown as Record<string, { models: string[] }>)[llm.kind]?.models ?? [];
  const preferred = TEST_MODELS[llm.kind];
  return preferred && list.includes(preferred) ? preferred : (list[0] ?? '');
}

/** 拿掉數學寫法（側欄是純文字，顯示不了公式）；價格的 $ 先保護起來（跟畫面顯示同一套規則） */
export function withoutMath(text: string): string {
  return protectCurrency(text)
    .replace(/(?<!\\)\$\$[\s\S]*?(?<!\\)\$\$/g, ' ')
    .replace(/(?<!\\)\$[^$\n]+?(?<!\\)\$/g, ' ')
    .replace(/\\\$/g, '$')
    .replace(/ {2,}/g, ' ');
}

/** 側欄的回答開頭：拿掉 Markdown 符號（粗體、標題、程式碼、表格），換行變空格 */
export function plainText(md: string): string {
  return withoutMath(md)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*\|?[-:| ]+\|[-:| ]*$/gm, ' ')
    .replace(/[*_`#>|]+/g, '')
    .replace(/^\s*[-+]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function textOf(m: DbMessage): string {
  const parts = m.content.parts ?? [];
  const t = parts
    .filter((p) => p.type === 'text')
    .map((p) => p.text ?? '')
    .join('');
  return t || (typeof m.content.content === 'string' ? m.content.content : '');
}

/**
 * OpenAI 相容的 GET <網址>/models；查不到就回 undefined（不算失敗），最多等 5 秒。
 * 同一個回應裡有上下文長度就一起收（vLLM、SGLang 是 max_model_len，OpenRouter 是 context_length）；超出可填範圍的不收
 */
async function listServerModels(
  llm: LlmConfig,
): Promise<{ ids: string[]; context?: Record<string, number> } | undefined> {
  const base = (llm.url || (llm.kind === 'ollama' ? OLLAMA_DEFAULT_URL : '')).replace(/\/+$/, '');
  if (!base) return undefined;
  try {
    const r = await fetch(base + '/models', {
      headers: { ...(llm.apiKey ? { authorization: `Bearer ${llm.apiKey}` } : {}), ...(llm.headers ?? {}) },
      signal: AbortSignal.timeout(MODELS_LOOKUP_MS),
    });
    if (!r.ok) return undefined;
    const j = (await r.json()) as { data?: { id?: unknown; max_model_len?: unknown; context_length?: unknown }[] };
    const ids: string[] = [];
    const context: Record<string, number> = {};
    const [lo, hi] = CONTEXT_TOKENS_RANGE;
    for (const d of j.data ?? []) {
      if (typeof d.id !== 'string') continue;
      ids.push(d.id);
      const n = d.max_model_len ?? d.context_length;
      if (typeof n === 'number' && Number.isInteger(n) && n >= lo && n <= hi) context[d.id] = n;
    }
    if (!ids.length) return undefined;
    return Object.keys(context).length ? { ids, context } : { ids };
  } catch {
    return undefined;
  }
}
