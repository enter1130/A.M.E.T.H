import type { ApprovalCard, ApprovalDecision, CutReason } from './events.js';
import { zhJoin } from './util.js';
// 對話紀錄、LLM 提供者、個人檔案、一般設定的資料格式（docs/03 §2.3、06、08 §2、10 §5）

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
  | {
      type: 'tool';
      toolCallId: string;
      toolName: string;
      args: unknown;
      result?: unknown;
      isError?: boolean;
      /** MCP 工具回傳的圖片：存在附件資料夾，跟附件一樣有網址、Main 補上路徑（UI-20） */
      images?: AttachmentInfo[];
      /** 這一步做出來的檔案的實際位置（寫入、修改、複製、搬移做完的；回答裡的檔案標籤，UI-34） */
      files?: string[];
    }
  /** 整理之前的對話（觀察記憶，UI-16）：排在實際整理的位置，花了幾秒 */
  | { type: 'organize'; sec: number };

/** 附件（07 §4）：顯示用的資訊；圖片的 url 是只開放 attachments 資料夾的自訂協定 */
export interface AttachmentInfo {
  name: string;
  kind: 'image' | 'pdf' | 'office' | 'text';
  url?: string;
  /** App 保存的複本在附件資料夾裡的檔名（Agent 從對話紀錄讀出來） */
  file?: string;
  /** 複本的完整路徑：Main 補上，點檔案標籤開啟用（10 §6.3） */
  path?: string;
  /** 讀不到的原因（有密碼、壞掉、檔案不見了）：Agent 從附件標記的說明讀出來，回答中由事件第 15 種帶來（全面檢查） */
  unreadable?: string;
}

/** 授權資料夾的一列（folders.list）：路徑；找不到這個資料夾（改名、刪掉、隨身碟拔掉）時 missing */
export interface FolderEntry {
  path: string;
  missing?: true;
}

/** 讀不到的附件（事件第 15 種）：附件資料夾裡的檔名、原因 */
export type UnreadableFile = { file: string; reason: string };

/** 附件標上讀不到的原因（回答中收到事件第 15 種時；Agent 記「正在回答」、畫面顯示都用這一個） */
export function markUnreadable<T extends Pick<AttachmentInfo, 'file'>>(
  list: readonly T[],
  files: readonly UnreadableFile[],
): (T & { unreadable?: string })[] {
  return list.map((a) => {
    const bad = files.find((f) => f.file === a.file);
    return bad ? { ...a, unreadable: bad.reason } : a;
  });
}

/**
 * 支援的檔案（附件、讀文件、計算的讀表和讀文字檔都照這一份，07 §4.1、§4.3）：副檔名 → 種類；
 * 圖片帶格式（mediaType），試算表（table）是 Office 檔裡讀表讀得了的（附件只放原始檔，技術驗證 73）。
 * Office 檔轉成 Markdown 讀（技術驗證 59）；舊格式 .doc、.xls、.ppt 讀不了。
 * mime：拖檔案時系統給的類型（拖著的時候瀏覽器只給類型、不給檔名；圖片就是 mediaType）
 */
const FILE_TYPES: Record<string, { kind: AttachmentInfo['kind']; mediaType?: string; table?: true; mime?: string[] }> =
  {
    '.png': { kind: 'image', mediaType: 'image/png' },
    '.jpg': { kind: 'image', mediaType: 'image/jpeg' },
    '.jpeg': { kind: 'image', mediaType: 'image/jpeg' },
    '.webp': { kind: 'image', mediaType: 'image/webp' },
    '.gif': { kind: 'image', mediaType: 'image/gif' },
    '.pdf': { kind: 'pdf', mime: ['application/pdf'] },
    '.docx': { kind: 'office', mime: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'] },
    '.xlsx': {
      kind: 'office',
      table: true,
      mime: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    },
    '.pptx': { kind: 'office', mime: ['application/vnd.openxmlformats-officedocument.presentationml.presentation'] },
    '.txt': { kind: 'text', mime: ['text/plain'] },
    '.md': { kind: 'text', mime: ['text/markdown'] },
    // 裝了 Excel 的 Windows 把 .csv 報成 application/vnd.ms-excel
    '.csv': { kind: 'text', mime: ['text/csv', 'application/vnd.ms-excel'] },
    '.json': { kind: 'text', mime: ['application/json'] },
    '.log': { kind: 'text', mime: ['text/x-log'] },
  };
const DRAG_MIME = new Set(Object.values(FILE_TYPES).flatMap((t) => t.mime ?? (t.mediaType ? [t.mediaType] : [])));
/** 拖著的檔案看起來支援嗎（只看得到類型；系統不認得的副檔名類型是空的，先當成支援，放開時再用檔名判斷） */
export const dragTypeSupported = (type: string): boolean => !type || DRAG_MIME.has(type);
/** 支援的副檔名（選檔案視窗用） */
export const SUPPORTED_EXTS = Object.keys(FILE_TYPES);
/** 某一種檔案的副檔名，給人看的寫法（例如 txt、md、csv）：錯誤訊息、工具說明照這份，不另外寫死 */
export const extsText = (kind: AttachmentInfo['kind']): string =>
  SUPPORTED_EXTS.filter((e) => FILE_TYPES[e]!.kind === kind)
    .map((e) => e.slice(1))
    .join('、');
const fileType = (name: string) => FILE_TYPES[name.slice(name.lastIndexOf('.')).toLowerCase()];
/** 檔案的種類（看副檔名；檔名或完整路徑都可以）；不支援的是 null */
export const attachmentKind = (name: string): AttachmentInfo['kind'] | null => fileType(name)?.kind ?? null;
/** 圖片的格式（image/png…）；不是圖片的是 undefined */
export const imageMediaType = (name: string): string | undefined => fileType(name)?.mediaType;
/**
 * 當圖片送給模型的格式（附件和授權資料夾的 read_file 同一份，全面檢查 08E-27）：
 * svg 這類伺服器解不開的會讓整個請求被拒（技術驗證 109）
 */
export const IMAGE_MEDIA_TYPES: readonly string[] = [
  ...new Set(Object.values(FILE_TYPES).flatMap((t) => (t.mediaType ? [t.mediaType] : []))),
];
/** 試算表（讀表讀得了的）：附件放進 /附件 時只放原始檔、不放讀出來的文字（技術驗證 73） */
export const isTable = (name: string): boolean => fileType(name)?.table === true;
export const ATTACHMENT_MAX_COUNT = 5;
export const ATTACHMENT_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const ATTACHMENT_MAX_FILE_BYTES = 20 * 1024 * 1024;
/** 檔案大小寫成 MB，無條件進位到小數一位（剛好超過上限一點點時，不會顯示成跟上限一樣）；附件、讀文件、輸入框的檔案標籤都用這個 */
export const mbText = (bytes: number): string =>
  `${Number((Math.ceil((bytes / 1024 / 1024) * 10) / 10).toFixed(1))} MB`;
/**
 * /附件 裡給模型讀的檔名：文字類、圖片、試算表就是原始檔；PDF、Word、簡報後面加 .txt（內容是讀出來的文字，read_file、搜尋才讀得到）。
 * 試算表只用讀表讀（技術驗證 73：有文字版時模型去數文字版的行數，總筆數多 1；沒有時 4 次都用讀表、都對）。
 * PDF、Word 的文字版要留（技術驗證 74：拿掉後長文件找條號、搜尋變慢，還答錯）
 */
export const readableName = (file: string): string => {
  const kind = attachmentKind(file);
  return kind === 'text' || kind === 'image' || isTable(file) ? file : `${file}.txt`;
};
/** 附件複本的檔名（Main 放進附件資料夾時）：前面加時間和序號，同名的附件不會互相蓋掉；只留安全的字元 */
export const attachmentCopyName = (stamp: number, i: number, name: string): string =>
  `${stamp}-${i}-${[...name].map((ch) => (/[\\/:*?"<>|]/.test(ch) || ch.charCodeAt(0) < 32 ? '_' : ch)).join('')}`;
/** 附件資料夾裡的檔名 → 使用者附的檔名（畫面顯示用）：拿掉 attachmentCopyName 加的時間和序號、readableName 加的 .txt */
export const attachmentShownName = (file: string): string => {
  const orig = file.replace(/^\d+-\d+-/, '');
  const base = orig.replace(/\.txt$/, '');
  // 只有支援的檔案（PDF、Word、簡報）才會被加 .txt；「筆記.txt」拿掉 .txt 剩「筆記」，不是加上去的
  return base !== orig && attachmentKind(base) && readableName(base) === orig ? base : orig;
};
/**
 * 新對話還沒有標題時的暫用標題（送出當下的畫面、側欄清單同一個，不會從 30 字跳成 40 字，全面檢查 08B-27）：
 * 第一則提問的開頭，沒打字就是附件的檔名；空白縮成一個
 */
export const firstTitle = (text: string, attachmentNames: readonly string[] = []): string =>
  (text.trim() ? text : attachmentNames.join('、')).replace(/\s+/g, ' ').trim().slice(0, 40);
export const ATTACHMENT_SCHEME = 'app-attachment';
/** 圖片縮圖的網址：只開放 attachments/<對話ID>/ 的自訂協定（Main 的 index.ts 註冊） */
export const attachmentUrl = (threadId: string, file: string) =>
  `${ATTACHMENT_SCHEME}://${threadId}/${encodeURIComponent(file)}`;
/** 附件太大的提示（選的時候畫面先擋、送出時 Main 再擋，同一句，全面檢查 08E-25）；不太大、不支援的是 undefined */
export function attachmentTooBig(name: string, size: number): string | undefined {
  const kind = attachmentKind(name);
  if (!kind) return undefined;
  const max = kind === 'image' ? ATTACHMENT_MAX_IMAGE_BYTES : ATTACHMENT_MAX_FILE_BYTES;
  return size > max
    ? `「${name}」太大（${mbText(size)}），${kind === 'image' ? '圖片' : '這種檔案'}最多 ${mbText(max)}`
    : undefined;
}
/** 不支援的檔案的提示（畫面和 Main 同一句）：只寫檔名，不列支援清單（太長，小面板放不下；2026-12-21 使用者決定） */
export const unsupportedAttachment = (name: string) => `不支援這種檔案：${name}`;

export interface ThreadMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: string;
  /** 提問的附件 */
  attachments?: AttachmentInfo[];
  /** 回答照順序的內容：文字、思考、工具、整理（每則回答都有；提問沒有） */
  parts?: ThreadPart[];
  /** 回答被停止（05「（已停止）」） */
  stopped?: boolean;
  /** 回答出錯（給畫面顯示錯誤那一行）；provider、model：出錯時用的（詳細資訊顯示，2026-12-21 起才有記） */
  error?: { category: string; message: string; provider?: string; model?: string };
  /**
   * 提問打 / 指定的 Skill、執行的任務卡（記在提問的 metadata，重試時一起再送，2026-12-15）；
   * 回答最上面的「使用了 Skill：名稱」「執行任務：名稱 ›」也從這裡讀（09 §19 決定 ⑤）
   */
  asked?: AskedWith;
  /** 回答的時間和結果：思考秒數、每一步的秒數和確認的決定、步數上限（Agent 記在回答的 metadata，重開 App 後還在；2026-12-02） */
  timing?: AnswerTiming;
  /** 回答 ID（提問、回答都有；Agent 記在訊息的 metadata）：畫面靠它對上進行中的回答、在別的視窗送出的提問 */
  runId?: string;
  /**
   * 沒存進紀錄就結束的回答（10 §6.3「回答沒做完時的最後一行」）：Agent 記的，放在原本的位置；這個欄位是它的提問（重試時再送一次，
   * 紀錄裡沒有這則提問時畫面也用它補上提問氣泡）。停止、出錯的另外有 stopped、error；都沒有的是中途斷掉（「沒回答完 · 重試」）。
   * 還沒做完的那一步已經顯示的內容在 parts、timing
   */
  unsaved?: { text: string; attachments?: AttachmentInfo[]; asked?: AskedWith };
}

/** 沒存進紀錄就結束的回答怎麼結束的（10 §6.3）：中途斷掉（App 關掉、助理當掉、排隊中就關掉）、按了停止、出錯 */
export type AnswerEnd = { kind: 'cut' } | { kind: 'stopped' } | { kind: 'error'; category: string; message: string };

/**
 * 提問打 / 指定的 Skill、執行的任務卡（2026-12-15）：Agent 記在提問的 metadata（Mastra 原生的訊息 metadata）。
 * 重試時一起再送（任務卡重送的是補充的話和任務，提問由 Main 照任務現在的指令重組）；App 重開補上暫停中的回答時也從這裡拿
 */
export interface AskedWith {
  skill?: { id: string; name: string };
  taskCard?: TaskCardInfo;
}

/** 送出的設定裡的 Skill、任務卡；都沒有就是 undefined */
export const askedOf = (a: AskedWith): AskedWith | undefined =>
  a.skill || a.taskCard
    ? { ...(a.skill ? { skill: a.skill } : {}), ...(a.taskCard ? { taskCard: a.taskCard } : {}) }
    : undefined;

/** 回答的時間和結果（Agent 照送出的事件記；等確認時暫存在對話的 metadata，App 重開接回後接著記） */
export interface AnswerTiming {
  /**
   * 每段思考的秒數，照順序（「已思考 N 秒」；一段到出現回答文字、工具呼叫、整理之前的對話為止，UI-21、2026-12-14）。
   * 改版前的回答只記了第一段（thinkSec），Agent 讀紀錄時轉成只有一個數字的清單
   */
  thinkSecs?: number[];
  /**
   * 回答沒有正常結束：停在步數上限「已達步數上限 · 繼續」；被模型的輸出長度上限切掉「回答太長被截斷 · 繼續」；
   * 被模型的內容過濾擋下「被模型的內容過濾擋下」（2026-12-08）；伺服器中途結束「回答沒有完成 · 繼續」、
   * 一個字都沒寫「模型沒有寫出回答 · 繼續」（2026-12-08，技術驗證 51）
   */
  reason?: CutReason;
  /** 每一步（工具呼叫 ID）：花的秒數（等確認的時間也算）、確認的決定、被停止、做出來的檔案的實際位置（回答裡的檔案標籤） */
  steps?: Record<string, { sec?: number; decided?: ApprovalDecision; stopped?: boolean; files?: string[] }>;
}

/**
 * 任務卡（任務的每一次執行都記：時間到、馬上執行一次、打 / 選的，還有任務的回答按「繼續」）：
 * 名稱和指令（點開「執行任務：名稱 ›」看）、使用者補充的話（重試時再送；按「繼續」的是「繼續」）
 */
export interface TaskCardInfo {
  id: string;
  name: string;
  prompt: string;
  extra?: string;
  /** 按「繼續」送的：重試時一樣只送「繼續」，不重送任務的指令 */
  continued?: true;
}

// ---- LLM 提供者（providers，所有個人檔案共用，06 §7） ----

/** 提供者種類：Mastra 內建的提供者 ID（例如 anthropic），或自訂網址 */
type ProviderKind = string;
const CUSTOM_KINDS = ['openai-compatible', 'ollama'] as const;
export const OLLAMA_DEFAULT_URL = 'http://localhost:11434/v1';
export const isCustomKind = (k: ProviderKind) => (CUSTOM_KINDS as readonly string[]).includes(k);
/** 自訂網址提供者實際用的網址：空白的 Ollama 用預設網址（OpenAI 相容沒有預設，回空字串） */
export const customUrl = (kind: ProviderKind, url: string | undefined): string =>
  (url ?? '').trim() || (kind === 'ollama' ? OLLAMA_DEFAULT_URL : '');

/** 畫面看得到的提供者：沒有 Key，只有「已設定 / 未設定」 */
export interface ProviderInfo {
  id: string;
  kind: ProviderKind;
  name: string;
  url?: string;
  hasKey: boolean;
  /** Key 解不開，已清除，要重新輸入（08 §5） */
  keyNeedsReentry: boolean;
  /** 自訂網址：上次測試連線查到的伺服器模型（助理設定頁的模型下拉清單用） */
  models?: string[];
  /** 自訂網址：伺服器回報的各模型上下文長度（token；沒回報的模型沒有） */
  modelContext?: Record<string, number>;
  /** 用這個提供者的個人檔案名稱（刪除、換種類前要知道，UI-35） */
  usedBy: string[];
}

/** 測試連線的參數：畫面上現在填的（還沒存）；key 沒填時用存著的（同一個 id、同一種提供者才用） */
export interface ProviderDraft {
  id?: string;
  kind: ProviderKind;
  url?: string;
  key?: string;
}

/**
 * providers.save 的參數（UI-35：按「儲存」一次存好）：key 沒給＝不改；
 * models、modelContext：這次測試連線查到的伺服器模型（自訂網址），沒給＝照舊（換了種類或網址就清掉）
 */
export interface ProviderInput extends ProviderDraft {
  name: string;
  models?: string[];
  modelContext?: Record<string, number>;
}

/** 有個人檔案在用、不能刪的原因（畫面和 Main 同一句） */
export const providerInUse = (users: readonly string[]): string =>
  `${users.map((u) => `「${u}」`).join('')}正在使用這個提供者，先換成別的模型`;

/** 網址欄的檢查（畫面在「網址」下面顯示、Main 存之前再檢查一次）：沒問題回空字串 */
export function providerUrlProblem(kind: ProviderKind, url: string): string {
  const u = url.trim();
  if (!isCustomKind(kind)) return '';
  if (!u) return kind === 'openai-compatible' ? '請填網址' : '';
  return /^https?:\/\/\S+$/i.test(u) ? '' : '要用 http:// 或 https:// 開頭';
}

/** 個人檔案選的模型（06 §3） */
export interface ModelChoice {
  providerId: string;
  model: string;
  vision: boolean;
  reasoning: boolean;
  /**
   * 模型的上下文長度（token，使用者在設定填；2026-12-08）。Mastra 的模型資料和 AI SDK 都沒有這個數字。
   * 沒填：用自訂網址伺服器回報的長度（ProviderInfo.modelContext），也沒有就對話紀錄最多帶 HISTORY_MAX_TOKENS（80,000）；
   * 有長度：上下文長度減掉一次回答的輸出上限（05 已確認）
   */
  contextTokens?: number;
}

/** 上下文長度可以填的範圍（token）：下限要比一次回答的輸出上限（16,384）大不少，留得下對話紀錄 */
export const CONTEXT_TOKENS_RANGE = [32_768, 10_000_000] as const;

export interface ProviderTestResult {
  ok: boolean;
  ms: number;
  /** 失敗時的錯誤分類和訊息（04 §6） */
  category?: string;
  message?: string;
  /** 自訂網址：伺服器上的模型（查 <網址>/models，查不到時沒有；09 §6 決定 ②） */
  models?: string[];
  /** 自訂網址：同一個回應裡伺服器回報的上下文長度（max_model_len 或 context_length；沒有或超出可填範圍就不收） */
  modelContext?: Record<string, number>;
  /** 自訂網址：伺服器連得上，但沒有模型清單（沒有 /models），選模型時自己輸入（08F-1） */
  noModelList?: boolean;
}

export type Capability = 'yes' | 'no' | 'unknown';

interface CatalogModel {
  id: string;
  vision: Capability;
  reasoning: Capability;
  releaseDate?: string;
  /** 提供者已停用（Mastra 模型資料的 deprecatedModels；2026-12-08）：選單裡排在最後、標「已停用」 */
  deprecated?: boolean;
}

/** 常用的提供者（設定精靈、設定頁的選單排在最前面，06 §5） */
export const COMMON_PROVIDERS: readonly string[] = [
  'openai',
  'anthropic',
  'google',
  'openrouter',
  'ollama',
  'openai-compatible',
];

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

/** 長期記憶最多幾個字：設定頁和助理自己記的同一個上限（全面檢查 ⑤，UI-40），設定頁下面顯示字數 */
export const MEMORY_MAX_CHARS = 20_000;
/** 超過上限時的原因：設定頁顯示、回給助理（助理的會再精簡後重寫） */
export const MEMORY_TOO_LONG = `長期記憶最多 ${MEMORY_MAX_CHARS.toLocaleString()} 個字，請精簡後再寫`;
/**
 * 設定頁存長期記憶的結果（UI-40）：saved＝存好了；changed＝你改的時候助理又記了新的事，沒存
 * （存檔時帶開始編輯時的內容，跟現在的不一樣就不存，不會蓋掉助理剛記的）
 */
export type MemorySave = 'saved' | 'changed';

/** 所有名稱最多幾個字（個人檔案、稱呼、助理的名字、提供者、MCP 伺服器、Skill、任務；10 §4，UI-35） */
export const NAME_MAX = 20;

/**
 * 名稱的檢查（畫面在「名稱」下面顯示、Main 存之前再檢查一次，同一份）：沒問題回空字串。
 * taken：同一種東西其他的名稱（不含自己）；what：「個人檔案」「提供者」「Skill」
 */
export function nameProblem(name: string, taken: readonly string[], what: string): string {
  const n = name.trim();
  if (!n) return '名稱不能空白';
  if (n.length > NAME_MAX) return `名稱最多 ${NAME_MAX} 個字`;
  if (taken.includes(n)) return zhJoin(`已經有叫「${n}」的`, what);
  return '';
}

/** 沒有填名稱、由 App 取的名稱：跟別的重複就加數字（「Anthropic 2」）；超過字數先截短 */
export function uniqueName(base: string, taken: readonly string[]): string {
  const b = base.trim().slice(0, NAME_MAX - 3);
  let n = b;
  for (let i = 2; taken.includes(n); i++) n = `${b} ${i}`;
  return n;
}

/** 清單用（側欄選單、設定頁） */
export interface ProfileSummary {
  id: string;
  name: string;
  type: ProfileType;
  color: AccentColor;
  /** 有沒有錯過的任務（個人檔案選單的紅點，10 §5.4） */
  hasMissed?: boolean;
}

/** 角色設定的預設（助理設定頁可以改，UI-10）：App 原本寫死的那句指示 */
export const DEFAULT_PERSONA =
  '你是使用者的個人助理。用繁體中文（台灣用語）回答，除非使用者用其他語言。回答簡潔、有條理。';
/** 角色設定最多幾個字 */
export const PERSONA_MAX = 2000;

export interface Profile extends ProfileSummary {
  /** 怎麼稱呼你（10 §4.1），可以空白 */
  nickname: string;
  model: ModelChoice | null;
  /** 角色設定（UI-10）：沒有＝預設（DEFAULT_PERSONA） */
  persona?: string;
  /** 助理的名字（UI-10，2026-12-03 從一般設定搬過來）：沒有＝沒取，指示裡不提 */
  assistantName?: string;
  /** 懸浮球的造型（09 §22，2026-12-03 起每個個人檔案一個）：沒有＝白球；解開過的造型所有個人檔案共用（AppSettings.unlockedSkins） */
  ballSkin?: BallSkin;
  /** 整理長對話（觀察記憶，UI-16，2026-12-09）：預設打開；只有關掉時存 false */
  organizeHistory?: false;
}

export interface ProfileInput {
  name: string;
  type: ProfileType;
  color: AccentColor;
  nickname?: string;
  /** 用哪個模型（新增表單預設帶目前個人檔案的，UI-39）；null＝還沒選；沒給＝跟目前的個人檔案一樣 */
  model?: ModelChoice | null;
  /** 授權資料夾（新增表單選的，UI-39）；Main 一個一個檢查 */
  folders?: string[];
}

export interface ProfileUpdate {
  id: string;
  name?: string;
  nickname?: string;
  /** 角色設定：空白或跟預設一樣＝還原預設 */
  persona?: string;
  /** 助理的名字：最多 20 字，空白＝沒取 */
  assistantName?: string;
  /** 整理長對話（UI-16）：開或關 */
  organizeHistory?: boolean;
  type?: ProfileType;
  color?: AccentColor;
}

// ---- 一般設定（settings.json，03 §6） ----

export const MAX_STEPS_DEFAULT = 20;
export const MAX_STEPS_RANGE = [5, 50] as const;

/** 外觀（10 §4.7）：跟隨系統 / 淺色 / 深色 */
export type Appearance = 'system' | 'light' | 'dark';

/** 懸浮球的角色（09 §22）：'ball'＝白球（公開版、預設），其他是造型包裡的造型 id（小寫英文、數字、-） */
export type BallSkin = string;
/** 球的 10 種狀態（畫面的動畫、造型包的檔名 fx-／face-／body-<狀態>.html 都照這份） */
export const BALL_STATES = [
  'idle',
  'typing',
  'shoot',
  'work',
  'confirm',
  'done',
  'error',
  'alert',
  'inhale',
  'reject',
] as const;
export type BallState = (typeof BALL_STATES)[number];
/** 換造型的動畫（動作在 ball.css，造型只提供特效）：swallow 吸進去吐出另一個、ring 降下來套上／飛走、flash 只閃一下、torii 鳥居從地面升起（光蓋住時換好、鳥居沉回去） */
export type BallSwapStyle = 'swallow' | 'ring' | 'flash' | 'torii';

/** 一個造型的 HTML 片段（都是造型包裡固定的內容，Main 檢查過才給畫面） */
interface BallSkinParts {
  /** .body 最前面：身體的形狀等 */
  bodyBack: string;
  /** .body 最後面（每個狀態都有）：光環、髮飾 */
  accessories: string;
  /** .face 裡（每個狀態都有） */
  face: string;
  /** .unit 裡、身體後面（不會被身體裁掉） */
  outside: string;
  /** 換造型動畫的特效 */
  swap: string;
  /** 每個狀態的特效（取代白球的；沒有＝那個狀態沒有特效） */
  fx: Partial<Record<string, string>>;
  /** 只有某些狀態才加在 .face 裡的 */
  stateFace: Partial<Record<string, string>>;
  /** 只有某些狀態才加在 .body 最後面的（身體裡面、會被身體裁切，例如螢幕畫面） */
  stateBody: Partial<Record<string, string>>;
}
export interface BallSkinDef {
  id: string;
  /** 在哪個包（包的 CSS 共用） */
  pack: string;
  /** 外層加的 class（包含包的 scope） */
  cls: string;
  swap: BallSwapStyle;
  /** 設定頁顯示的名字（造型包裡寫的；跟出現條件分開，2026-12-03）；沒有就用 id */
  name?: string;
  parts: BallSkinParts;
}
export interface BallSkinPackCss {
  id: string;
  /** 每條 CSS 規則都要有這個 class */
  scope: string;
  /** @keyframes 的名字都要用這個開頭 */
  keyframes: string;
  css: string;
}
/** 畫面拿得到的造型：目前用的、解開的、自己做的沒暗號的（沒解開的連名字都不給） */
export interface BallSkinsView {
  current: BallSkin;
  /** label：設定頁顯示的名字（造型包裡的 name，沒有就是 id） */
  skins: (BallSkinDef & { label: string; own: boolean })[];
  packs: BallSkinPackCss[];
  /** 讀不進來的包（設定頁的造型區顯示） */
  problems: { pack: string; reason: string }[];
  /** 自己做的造型包放的資料夾 */
  folder: string;
}

/** 出現條件只存雜湊（SHA-256，前面加 BALL_PHRASE_SALT；跟 scripts/skin-hash.mjs 一樣）：程式碼、測試、造型包裡都沒有原文（原文只在本機的 docs/private） */
const BALL_PHRASE_SALT = 'ameth-ball:';
export async function ballPhraseHash(phrase: string): Promise<string> {
  // 不分大小寫、全形半形（NFKC＋小寫，2026-12-03）；scripts/skin-hash.mjs 要做一樣的事
  const norm = phrase.normalize('NFKC').toLowerCase();
  const buf = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(BALL_PHRASE_SALT + norm));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * 送出的內容可能是懸浮球造型的出現條件嗎（細節見 docs/private）：去掉前後空白後 1～24 個字，而且沒有附件、Skill、任務。
 * 是的話回傳去掉空白的那句（交給 Main 比對），不是回傳 null
 */
export function ballPhraseCandidate(
  text: string,
  extras: { attachments?: number; skill?: string; task?: string } = {},
): string | null {
  if (extras.attachments || extras.skill || extras.task) return null;
  const t = text.trim();
  return t && t.length <= 24 ? t : null;
}

export interface MainWindowPlace {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized: boolean;
}

export interface AppSettings {
  maxSteps: number;
  onboarded: boolean;
  appearance: Appearance;
  /** 開機自動啟動（07 §5.7），預設關 */
  launchAtLogin: boolean;
  /** 懸浮球：系統匣隱藏了（重開後還記得，09 §10 決定 ⑤） */
  ballHidden?: boolean;
  /** 懸浮球：拖過的位置（球中心，螢幕座標 DIP；09 §10 決定 ③） */
  ballPosition?: { x: number; y: number };
  /** 主視窗上次的大小、位置（沒放到最大時的）、是不是放到最大（UI-38 ⑪） */
  mainWindow?: MainWindowPlace;
  /** 解開過的造型（09 §22，所有個人檔案共用）：設定頁的造型區只列這些 */
  unlockedSkins?: string[];
}

// ---- Main 交給 Agent 的 chat.send（03 §4：Main 附上 LLM 設定和 Key） ----

export interface LlmConfig {
  kind: ProviderKind;
  providerName: string;
  model: string;
  url?: string;
  apiKey?: string;
  vision: boolean;
  reasoning: boolean;
  /** 上下文長度：使用者填的（ModelChoice.contextTokens），沒填用伺服器回報的 */
  contextTokens?: number;
}

/**
 * 暫停中、等使用者確認的回答（09 §21：Mastra 的執行前確認或 suspend，存在資料庫裡，App 重開也找得到）。
 * Agent 啟動時列出來交給 Main：Main 用它還原確認卡（卡片的欄位跟事件「需要確認」同一份）、任務的「等你確認 24 小時」從 suspendedAt 算
 */
export interface SuspendedRun extends ApprovalCard {
  runId: string;
  threadId: string;
  /** 個人檔案 ID：接回時用這個個人檔案的設定 */
  resourceId: string;
  toolCallId: string;
  /** 什麼時候暫停的（ISO） */
  suspendedAt: string;
  /** 暫停前做完的步驟的秒數、確認的決定、每段思考的秒數（暫停時存在對話的 metadata；App 重開後還原畫面用，2026-12-15） */
  timing?: AnswerTiming;
}

/**
 * 找暫停中的回答（chat.suspended）時 Main 給的：每個個人檔案的授權資料夾、助理的資料夾和啟用的 MCP 伺服器。
 * Agent 用它建跟回答時一樣的資料夾樹，還原的確認卡才算得出搬到哪裡、會不會蓋掉舊檔（UI-33）
 */
export interface SuspendedRunsArgs {
  profiles: Record<string, Pick<AgentChatSendArgs, 'folders' | 'ownFolder' | 'mcpServers'>>;
}

/**
 * 回答裡的樹裡路徑連結換成電腦上的位置（Agent 的 files.resolve，全面檢查）：那個對話、它的個人檔案現在的設定
 * （授權資料夾、助理的資料夾、啟用的 MCP 伺服器），跟送出時同一份
 */
export interface ResolvePathArgs extends Pick<
  AgentChatSendArgs,
  'resourceId' | 'folders' | 'ownFolder' | 'mcpServers'
> {
  threadId: string;
  path: string;
}

export interface AgentChatSendArgs {
  threadId?: string;
  text: string;
  /** 個人檔案 ID ＝ Mastra 的 resourceId */
  resourceId: string;
  llm: LlmConfig;
  maxSteps: number;
  nickname: string;
  /** 這個個人檔案的角色設定（UI-10）：沒有＝預設 */
  persona?: string;
  /** 這個個人檔案的助理的名字（UI-10），空白＝沒取 */
  assistantName: string;
  /** 這個個人檔案關掉了「整理長對話」（觀察記憶，UI-16）：這次請求不整理、不帶筆記 */
  organizeOff?: boolean;
  /** 這個個人檔案授權的資料夾（07 §3.4，每次附上） */
  folders: string[];
  /** 這個個人檔案的助理的資料夾（App 資料夾的 files/<個人檔案 ID>，UI-34）：一直掛著，沒說存哪裡時存這裡 */
  ownFolder: string;
  /** App 自己的資料夾（Agent 用它找這個對話的附件 attachments/<對話ID>；授權資料夾不能包含它，07 §3.3） */
  appDataDir: string;
  /** 附件（Main 檢查、複製好的；07 §4.5） */
  attachments?: { path: string; name: string; kind: AttachmentInfo['kind']; file: string }[];
  /** 這個個人檔案啟用的 MCP 伺服器 ID（07 §7.3：Agent 只把這些伺服器的工具交給這次回答） */
  mcpServers?: string[];
  /** 這個個人檔案啟用的 Skill（SKILL.md 資料夾的路徑，Main 附上；07 §5.9、09 §17） */
  skills?: string[];
  /** 使用者打 / 指定的 Skill（內部名稱、中文名稱）：這次附上的資訊（runContext）多一句請它啟用（09 §17 決定 ① A） */
  skill?: { id: string; name: string };
  /** 任務執行（09 §19 決定 ③）：你不在電腦前時不用問就可以做的工具（只對需確認等級的有用，危險的照樣問；MCP 工具是 mcpPreallowKey，09 §34） */
  allow?: string[];
  /** 任務卡（09 §19 決定 ⑤）：在目前的對話裡跑，提問（text）就是任務的指令；這裡只是記著是哪個任務（提問和回答的 metadata） */
  taskCard?: TaskCardInfo;
  /** 任務執行（09 §19 決定 ②）：新對話先建好（固定標題，metadata 記任務），Mastra 自動產生的標題不會蓋掉（技術驗證 20） */
  task?: ThreadTask & { title: string };
}
