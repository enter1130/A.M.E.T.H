// Agent 的核心：用 Mastra 產生回答、管理對話紀錄、測試連線、提供者清單
// 規格：docs/05（Agent Loop）、06（LLM）、03 §2.3（threads、providers）、04（事件）
import path from 'node:path';
import fs from 'node:fs';
import { Mastra } from '@mastra/core';
import { Agent } from '@mastra/core/agent';
import { RequestContext } from '@mastra/core/request-context';
import { ToolSearchProcessor } from '@mastra/core/processors';
import { noopLogger } from '@mastra/core/logger';
import { createTool } from '@mastra/core/tools';
import { Memory } from '@mastra/memory';
import { LibSQLStore } from '@mastra/libsql';
import { z } from 'zod';
import { attachmentsDir } from '@projecta/shared/node';
import {
  askedOf,
  markUnreadable,
  type AgentChatSendArgs,
  type AnswerEnd,
  type AskedWith,
  type ChatEventBody,
  type LlmConfig,
  type ThreadMessage,
  type ThreadSummary,
  type SuspendedRun,
  type ResolvePathArgs,
  type SuspendedRunsArgs,
  type ThreadTask,
  DEFAULT_PERSONA,
  firstTitle,
  MEMORY_MAX_CHARS,
  MEMORY_TOO_LONG,
  mcpMissingText,
  type MemorySave,
  type SkillMcpMissing,
  goneText,
  UserError,
} from '@projecta/shared';
import { INTERNAL_ERROR, type ResumeReply, type Resumer, type Runner } from './chat-queue.js';
import {
  codeModeInstructions,
  createCodeTools,
  createFileTools,
  createSkillTools,
  createTaskTools,
  DENY_REASON,
  fileToolAsk,
  skillToolAsk,
  STOP_REASON,
  taskToolAsk,
  type Describe,
  type Reply,
} from '@projecta/tools';
import { buildWorkspace, savedFilesOf, workspaceToolAsk, type FilesWorkspace } from './workspace.js';
import { afterExternal, approvalCard, askCard, Confirmations, describeWith, toolGuard } from './approval.js';
import { recordOf, RunningAnswers, StepParts } from './running-answers.js';
import type { MainBridge } from './main-bridge.js';
import type { McpManager } from './mcp.js';
import { toolResultForScreen, Translator, type RunOutcome } from './translate.js';
import { RunTiming, type TimingState } from './run-timing.js';
import { buildUserInput, splitAttachments, toolImageSaver, unreadableIn } from './attachments.js';
import {
  createModel,
  reasoningOptions,
  stepFinishInfo,
  translatorFor,
  type ModelCallTiming,
  type StepFinishInfo,
} from './model.js';
import { afterRun, type Since } from './after-run.js';
import { messagesSince, textOf, toThreadMessages, type DbMessage } from './thread-view.js';
import type { ShrinkImage } from './tool-output.js';

/**
 * MCP 工具超過這個數量就改用 Mastra 的工具搜尋（09 §14 決定 ②）。2026-12-16 由 20 改成 60（技術驗證 90）：
 * 前綴快取用得到，57 個工具直接送也在 0.3 秒內開始回答、不會選錯；工具搜尋時常先呼叫還沒載入的工具、失敗一次
 */
export const TOOL_SEARCH_THRESHOLD = 60;

/**
 * 長期記憶（07 §6、09 §7 3b 決定 ①）：儲存和 updateWorkingMemory 工具用 Mastra 的，
 * 但每次附上的指示換成我們自己的——Mastra 預設是約 2,100 字的英文規則和英文範本（05「三層」：指示只放事實）。
 * 最後一句（技術驗證 99、100）：使用者說「記錄到長期記憶」時，沒那句 5/5 把每次附上的現在時間也記進去，有那句 0/5
 */
class AssistantMemory extends Memory {
  /**
   * 上限（全面檢查 ⑤，UI-40）：設定頁和助理的 updateWorkingMemory 都經過這裡，同一個上限；
   * 助理寫太長時工具失敗，原因回給它（請它精簡後再寫）
   */
  override async updateWorkingMemory(a: Parameters<Memory['updateWorkingMemory']>[0]) {
    if (a.workingMemory.length > MEMORY_MAX_CHARS) throw new Error(MEMORY_TOO_LONG);
    return super.updateWorkingMemory(a);
  }

  protected override getWorkingMemoryToolInstruction({ data }: { data: string | null }): string {
    return [
      `你記得的事（這個使用者的長期記憶）：\n${data?.trim() || '（還沒有）'}`,
      '使用者告訴你關於他自己、之後用得到的事（例如住哪裡、偏好）時，用 updateWorkingMemory 記下來；傳入完整的條列（原本的加上新的）。現在時間每次都會給，不要記；已經記過的不用重複記。',
    ].join('\n');
  }
}

/** Mastra 的長期記憶工具 */
const MEMORY_TOOL = 'updateWorkingMemory';
/** 這次的提問（附件已經放進 /附件）：第一段才有 */
type UserInput = Awaited<ReturnType<typeof buildUserInput>>;
/** Mastra 存進資料庫前會拿掉的工具（工作記憶）：Agent 另外記在回答的 metadata，畫面才顯示得出來 */
const HIDDEN_BY_MASTRA = new Set([MEMORY_TOOL]);
/**
 * 改長期記憶（全面檢查 07-8、技術驗證 102）：平常不問；這次提問讀過外部內容之後才問（askFor 只在那時候用這個），
 * 卡上放改完之後的整份記憶
 */
const memoryToolAsk: Describe = (toolName, args) =>
  toolName === MEMORY_TOOL
    ? {
        level: 'confirm',
        reason: '更新長期記憶',
        show: { kind: 'text', text: String((args as { memory?: unknown } | null)?.memory ?? '') },
      }
    : undefined;
/** 建立 Agent 時的預設指示；每次回答都用 runInstructions 換掉（含個人檔案的角色設定，UI-10） */
const INSTRUCTIONS = DEFAULT_PERSONA;
const TITLE_INSTRUCTIONS =
  '根據使用者的第一則訊息，用繁體中文產生 4～12 個字的對話標題。只回標題本身，不要標點、引號或說明。';
/** 模型產生的標題超過這個長度就當作失敗（gemma 有時把回答當成標題，2026-11-30），改用第一則提問的開頭 */
const TITLE_MAX = 30;
/** Mastra 按停止時代替工具存的結果開頭（spikes/12） */
const ABORTED_PREFIX = 'Tool execution was aborted';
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
 * - 只有「停下來整理」（bufferTokens: false，2026-12-11 使用者決定，技術驗證 76）：Mastra 預設還會在背景每約 6,000 token 先整理一份、
 *   到門檻直接換上，兩種混在一起，背景那種畫面看不到；關掉後到門檻就停下來整理，畫面顯示「正在整理之前的對話…」
 * - 訊息的門檻 = 模型的上下文長度 × 0.4（organizeAt）；每次請求帶的門檻不會生效（技術驗證 52 E6），
 *   所以每個門檻一個 Memory，Agent 的 memory 用函式每次回答選一個（Mastra 原生的動態記憶，技術驗證 76 F3）。筆記的門檻用預設的 40,000
 * - 整理用的模型是 auto：App 裡實測都是使用者選的模型和 Key（技術驗證 52 第三輪；mastra-service.test 固定住這個行為）
 * - failurePolicy 'continue'：整理失敗時照常回答（預設 'abort' 會讓回答直接結束、沒有錯誤，技術驗證 52 D7）
 * - maxRetries 2：預設 8 次時，整理一直失敗要卡約 4 分鐘才放棄（技術驗證 52 E2）
 * - continuationHints 關掉：不附「目前任務、建議回答」那兩段英文（指示只放必要的；第二輪 C 組關掉時一樣都會重新查）
 * 個人檔案關掉時，每次請求帶 observationalMemory: false（Mastra 原生的覆寫，技術驗證 52 E7）
 */
const OBSERVATIONAL_MEMORY = {
  observation: { failurePolicy: 'continue', maxRetries: 2, continuationHints: false, bufferTokens: false },
  reflection: { failurePolicy: 'continue', maxRetries: 2, continuationHints: false },
} as const;
/** 整理長對話的門檻是上下文長度的幾成（2026-12-11 使用者決定：128k 的模型約 5.1 萬 token 就整理） */
const ORGANIZE_RATIO = 0.4;
/** 這次回答整理長對話的門檻（token）：使用者在設定填了上下文長度就用它，沒填用對話紀錄的預設預算（80,000 → 32,000） */
export function organizeAt(llm: Pick<LlmConfig, 'contextTokens'>): number {
  return Math.round((llm.contextTokens ?? HISTORY_MAX_TOKENS) * ORGANIZE_RATIO);
}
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

interface ServiceOptions {
  dataDir: string;
  /** 只有測試模式：多一個測試用工具（讓自動測試能觸發「步數上限」） */
  debugTools?: boolean;
}

/**
 * 工具以外的事（技術驗證 98，參考 projectChat）。只在這次回答沒有 MCP 工具時加（技術驗證 102）：有瀏覽器的 MCP 工具時，
 * 深度思考關著的 gemma 照這句的字面說自己不能上網，不去用工具（0/5；不加 5/5）。有沒有 MCP 工具清單本來就不同，不多影響前綴快取
 */
const CANT_DO = '工具清單以外的事（例如上網、讀網址的內容）做不到，要直接說做不到，不要假裝做過或用猜的。';

/**
 * 每次呼叫 LLM 附上的指示（不存進對話紀錄）：只放不會變的——角色、稱呼、助理的名字（05「三層」，2026-11-26）；
 * 例外是能力的兩句：「看圖片」的設定（開或關都說一句）：模型對自己能不能看圖有既定認知，實測不會去查工具；
 * 工具以外的事做不到（沒有 MCP 工具時才加，見 CANT_DO；技術驗證 98：沒有上網工具時問網址，沒這句時會先寫計算的程式想抓網頁，平均 42 秒才說做不到，有這句 10 秒）。
 * 已知限制：同一個對話裡先看過圖、再關掉，gemma 會相信對話紀錄而不是這句（放在問題前面也一樣，實測 2026-11-26）。
 * 授權資料夾由 Workspace 原生的掛載清單提供（09 §24）；行為的限制在程式和工具裡做，不寫成規則塞進這裡。
 * 每次都會變的（現在時間、這次的 Skill）放在 runContext：指示在送給模型的最前面，一變伺服器的前綴快取就整段用不上（spikes/23）
 */
function runInstructions(
  nickname: string,
  vision: boolean,
  assistantName: string,
  persona: string | undefined,
  codeInstructions: string,
  hasMcpTools: boolean,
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
  if (!hasMcpTools) lines.push(CANT_DO);
  // 計算（Code mode，技術驗證 62～64）：Mastra 產生的用法和 external_* 的型別，內容固定
  lines.push('', codeInstructions);
  return lines.join('\n');
}

/**
 * 這次才有的資訊（現在時間、用不了的 MCP 伺服器、指定的 Skill；spikes/23）：用 Mastra 原生的 context（每次呼叫帶的額外訊息）送，排在舊對話後面、這次的提問前面，
 * 不存進對話紀錄；前面的指示和舊對話每次都一樣，伺服器的前綴快取用得到（實測快了將近 10 倍）。
 * 要用 user 角色：system 角色的訊息 Mastra 一律放到最前面
 */
function runContext(now: Date, mcpOff: readonly SkillMcpMissing[], skill?: { id: string; name: string }): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'full', timeStyle: 'short', timeZone: tz }).format(now);
  // 不加「App 附上的資訊」這類標記：gemma 會以為使用者附了圖或檔案，到處找（技術驗證 85）
  const lines = [`現在時間：${time}（時區 ${tz}）。`];
  // 啟用了但沒連上的 MCP 伺服器：沒這句時助理不知道有這個伺服器，只說做不到、叫使用者自己上傳檔案（技術驗證 112）
  if (mcpOff.length)
    lines.push(`現在用不了的 MCP 伺服器：${mcpMissingText(mcpOff)}。使用者可以到設定頁「MCP 伺服器」處理。`);
  // 使用者打 / 指定的 Skill：只有這次加一句（09 §17 決定 ① A，技術驗證 18：gemma 照做）
  if (skill)
    lines.push(`使用者這次指定了 Skill「${skill.name}」（${skill.id}）：請先用 skill 工具啟用它，照它的做法回答。`);
  return lines.join('\n');
}

/** 接回：使用者實際的決定（一律允許可能降成允許這一次）和暫停在哪個工具呼叫（Mastra 的 listSuspendedRuns） */
type Decided = {
  toolCallId: string;
  reply: Reply;
  call: Awaited<ReturnType<Agent['listSuspendedRuns']>>['runs'][number]['toolCalls'][number] | undefined;
};

/** 測試用工具：只有 AGENT_TEST_TOOLS=1 時才有（selftest，或 dev 設了 AMETH_TEST_TOOLS=1），讓自動測試能觸發「步數上限」 */
const PING_TOOL = createTool({
  id: 'ping',
  description: '測試用：回傳 pong',
  inputSchema: z.object({}),
  execute: async () => ({ pong: true }),
});

/** requestContext 裡只放回答 ID（技術驗證 21 第 3 段：Mastra 暫停時會把 requestContext 整份存進資料庫，金鑰不能放進去） */
const RUN_ID = 'runId';
const runIdOf = (rc: RequestContext) => String(rc.get(RUN_ID) ?? '');

export class MastraService {
  /** 記憶的讀寫（對話、長期記憶）：門檻是沒填上下文長度時的那一個；回答時 Agent 依門檻選（memoryFor） */
  readonly memory: AssistantMemory;
  /** 每個整理門檻一個 Memory（同一個資料庫）：門檻 → Memory */
  private readonly memories = new Map<number, AssistantMemory>();
  private readonly storage: LibSQLStore;
  private readonly debugTools: boolean;
  /**
   * 唯一的 Agent（09 §21）：註冊在 Mastra，暫停的狀態存在同一個資料庫（App 重開也接得回來）。
   * 模型和 Skill 每次依回答 ID 從 live 拿；工具、指示每次呼叫時帶（第一段和接回都一樣，依那個對話所屬個人檔案的設定）
   */
  private readonly assistant: Agent;
  /** 正在跑的這一段：模型（含金鑰，只在記憶體）、Skill */
  private readonly live = new Map<
    string,
    { model: unknown; skills: string[]; workspace: FilesWorkspace; organizeAt: number }
  >();
  /** 回答的時間和結果（回答 ID → 記到一半的；暫停中也留著，回答結束時寫進回答的 metadata） */
  private readonly timings = new Map<string, RunTiming>();
  /**
   * 每個個人檔案現在的授權資料夾（Main 在設定頁加入、移除時送來，全面檢查 13）：進行中的回答移除了就不能再讀寫。
   * 沒有這個個人檔案的（Agent 剛啟動、還沒改過）照送出時的清單
   */
  private readonly grantedFolders = new Map<string, readonly string[]>();
  /** 正在回答的（App 被關掉時用來找出被打斷的回答，技術驗證 49） */
  private readonly running: RunningAnswers;
  /** 確認（09 §21）：要不要問、「一律允許」（存在對話的 metadata） */
  private readonly confirmations: Confirmations;

  constructor(o: ServiceOptions) {
    fs.mkdirSync(o.dataDir, { recursive: true });
    // libsql 的檔案路徑用正斜線（技術驗證 #8）
    const url = 'file:' + path.join(o.dataDir, 'assistant.db').replace(/\\/g, '/');
    const storage = new LibSQLStore({ id: 'assistant', url });
    this.storage = storage;
    this.memory = this.memoryFor(organizeAt({}));
    this.confirmations = new Confirmations(this.memory);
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
      // 整理長對話的門檻跟著這次回答的模型（organizeAt）：每次回答依門檻選一個 Memory
      memory: ({ requestContext }) => {
        const l = this.live.get(runIdOf(requestContext));
        return l ? this.memoryFor(l.organizeAt) : this.memory;
      },
    });
    // Mastra 自己的日誌會把整個請求（含對話內容）印到主控台，關掉（spikes/10 發現；註冊到 Mastra 後也一樣，技術驗證 21 P4）
    agent.__setLogger(noopLogger);
    this.assistant = new Mastra({ agents: { assistant: agent }, storage, logger: noopLogger }).getAgent('assistant');
  }

  /** 這個整理門檻的 Memory（沒有就建一個；設定除了門檻都一樣） */
  private memoryFor(messageTokens: number): AssistantMemory {
    let m = this.memories.get(messageTokens);
    if (!m) {
      m = new AssistantMemory({
        storage: this.storage,
        options: {
          // emitEvent：「結束」會等標題存好才送出，畫面在結束後重讀清單就有標題（spikes/10）
          generateTitle: { emitEvent: true, instructions: TITLE_INSTRUCTIONS },
          // 長期記憶：每個個人檔案（resourceId）一份，所有對話共用；不用範本，就是一段中文條列
          workingMemory: { enabled: true, scope: 'resource', template: '' },
          // 對話紀錄的上限：只在整理長對話關掉時有用（打開時 Mastra 不看這個數字，技術驗證 52）
          messageHistory: { maxTokens: HISTORY_MAX_TOKENS },
          observationalMemory: {
            ...OBSERVATIONAL_MEMORY,
            observation: { ...OBSERVATIONAL_MEMORY.observation, messageTokens },
          },
        },
      });
      this.memories.set(messageTokens, m);
    }
    return m;
  }

  /** 產生一次回答的第一段（交給 ChatQueue） */
  readonly runner: Runner<AgentChatSendArgs> = (ctx) => this.segment(ctx, null);
  /** 使用者回覆了確認：接回同一個回答（09 §21） */
  readonly resumer: Resumer<AgentChatSendArgs> = (ctx, r) => this.segment(ctx, r);

  /** 跑一段：第一段（resume 是 null）或接回。工具、模型、指示每次依 args 重建（App 重開後接回也一樣） */
  private async segment(
    { runId, args: sent, threadId, signal, out }: Parameters<Runner<AgentChatSendArgs>>[0],
    resume: ResumeReply | null,
  ): Promise<RunOutcome> {
    const startedAt = Date.now();
    const { llm } = sent;
    const t = translatorFor(llm);
    const providerOptions = reasoningOptions(llm);
    // 新對話先建好，記第一則提問的文字（清單沒有標題時顯示它）：回答開始時就記，第一步還沒做完 App 就被關掉，清單也不會是空白一列
    // （2026-12-15；Mastra 自動產生的標題在回答收尾時才有，沒有標題時才產生）。
    // 任務執行的新對話（09 §19）：固定標題、metadata 記任務，Mastra 自動產生的標題不會蓋掉（技術驗證 20）
    if (!resume && !(await this.memory.getThreadById({ threadId }))) {
      const { title = '', ...task } = sent.task ?? {};
      await this.memory.createThread({
        threadId,
        resourceId: sent.resourceId,
        title,
        metadata: {
          firstText: firstTitle(
            sent.text,
            (sent.attachments ?? []).map((x) => x.name),
          ),
          ...(sent.task ? { task } : {}),
        },
      });
    }
    // 回答的時間：照送給畫面的事件記（確認的決定也是）；App 重開後接回時，從對話 metadata 暫存的接著記
    const timing =
      this.timings.get(runId) ?? new RunTiming(resume ? await this.pendingTiming(threadId, runId) : undefined);
    if (!resume) timing.state.startedAt = startedAt;
    // 這個回答的提問：第一段是送來的；接回時 Main 不帶提問，從紀錄裡這個回答的那則提問取（打 / 指定的 Skill、任務卡記在它的 metadata）。
    // 接回的這一段也照它記「正在回答」（模型那邊 Mastra 從暫停時的快照接著做，本來就看得到第一段附上的資訊）
    const q = resume
      ? await this.questionOf(threadId, sent.resourceId, timing.state.startedAt)
      : { text: sent.text, attachments: sent.attachments ?? [], asked: askedOf(sent) };
    const args: AgentChatSendArgs = resume ? { ...sent, ...q.asked } : sent;
    // 收尾時只讀這個回答的訊息（技術驗證 41）：run 從第一段開始（含使用者那則）、segment 是這一段新增的
    const since = { run: timing.state.startedAt, segment: startedAt };
    const send = (body: ChatEventBody) => {
      timing.see(body);
      out(body);
    };
    // 記下執行中的工具（spikes/12：按停止時要等它們真的結束）
    const inflight = new Set<Promise<unknown>>();
    const realResults = new Map<string, unknown>();
    const hold = <T>(p: Promise<T>): Promise<T> => {
      inflight.add(p);
      p.then(
        () => inflight.delete(p),
        () => inflight.delete(p),
      );
      return p;
    };
    const track = <T>(toolCallId: string, p: Promise<T>): Promise<T> =>
      hold(
        p.then((r) => {
          realResults.set(toolCallId, r);
          return r;
        }),
      );
    // 這次的附件放進 /附件（第一段才放；接回時已經在了）：要在建 Workspace 之前，/附件 才掛得上
    const begin: { resume: ResumeReply } | { input: UserInput } = resume
      ? { resume }
      : { input: await buildUserInput(args.text, args.attachments, { runId, ...(q.asked ? { asked: q.asked } : {}) }) };
    // 讀不到的附件（有密碼、壞掉）：畫面上那個附件寫原因；記在「正在回答」裡，沒回答完時也看得到
    const unreadable = 'input' in begin ? unreadableIn(begin.input) : [];
    if (unreadable.length) {
      send({ type: 'unreadable', files: unreadable });
      if (q.attachments) q.attachments = markUnreadable(q.attachments, unreadable);
    }
    const attDir = attachmentsDir(args.appDataDir, threadId);
    const workspace = this.workspaceFor(threadId, args);
    // 執行前要不要問、確認卡的等級、標題和要做什麼：全部的工具同一張表（07 §3.2）；檔案的看這次的掛載樹
    const describe = this.askFor(args.resourceId, threadId, timing, workspace.filesystem, args.allow ?? []);
    t.savedFiles = savedFilesOf(workspace.filesystem);
    // 接回：先送出「使用者已回覆」，再等 MCP 連線、建工具（不然按了允許，卡片要等 MCP 連完才有反應）
    const start = 'resume' in begin ? await this.decide(runId, threadId, args, begin.resume, describe, send) : begin;
    // MCP：只有這個個人檔案啟用的伺服器（07 §7.3）；同一套「等工具真的結束」
    const mcpTools =
      (await this.mcp?.toolsFor(
        args.mcpServers ?? [],
        { signal, track, waiting: (servers) => send({ type: 'mcpWait', servers }) },
        args.resourceId,
      )) ?? {};
    const mcpOff = this.mcp?.unavailable(args.mcpServers ?? [], args.resourceId) ?? [];
    // App 的檔案工具（搬移、複製、刪除、讀文件）：用同一個 Workspace 的 filesystem
    const fileTools = createFileTools({
      fs: workspace.filesystem,
      signal,
      // 跟任務、Skill 同一個向 Main 發請求的方法：Main 沒連上時同一句（全面檢查 01-38）
      trash: async (paths) => {
        await this.mainRequest(args.resourceId, threadId)('files.trash', { paths });
      },
      track,
    });
    // 計算（Code mode，技術驗證 62～64、68、73）：一直都有（說明固定在指示裡）；程式可以呼叫讀表、讀文件、讀文字檔
    const codeTools = createCodeTools({ workspace, readDocument: fileTools.readDocument });
    // 任務（07 §5.3）：保存和計時在 Main
    // 任務、Skill 的工具向 Main 發的請求也算執行中：按停止時等 Main 做完（全面檢查 01-19）
    const toMain = this.mainRequest(args.resourceId, threadId);
    const request = (fn: string, a: Record<string, unknown>) => hold(toMain(fn, a));
    const taskTools = createTaskTools({ request });
    // 對話中的 Skill（09 §17 步驟 6、UI-42）：新增、查看、修改、刪除都經 Main，跟設定頁同一份（新增的在這次回答的個人檔案啟用，09 §21 決定 ③）
    const skillTools = createSkillTools({ request });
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
      workspace,
      organizeAt: organizeAt(llm),
    });
    const requestContext = new RequestContext();
    requestContext.set(RUN_ID, runId);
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
        codeModeInstructions(),
        Object.keys(mcpTools).length > 0,
      ),
      // 這次才有的（現在時間、用不了的 MCP 伺服器、Skill）：放在舊對話後面，不讓最前面的指示每次都變（spikes/23）
      context: [{ role: 'user' as const, content: runContext(new Date(), mcpOff, args.skill) }],
      maxSteps: args.maxSteps,
      // 每一步做完就存（Mastra 原生，技術驗證 49）：App 被關掉時，提問和做完的步驟不會不見
      savePerStep: true,
      abortSignal: signal,
      // 執行前的確認：Mastra 原生的（技術驗證 66）。要問的工具先停下來等使用者，允許才執行
      requireToolApproval: this.confirmations.gate(threadId, args.allow ?? [], describe),
      // 已經按了停止：之後的工具呼叫在這裡擋，全部的工具（含 Workspace 的）同一個地方
      // 工具做完：MCP 的圖存進這段對話的附件資料夾（技術驗證 81）
      hooks: {
        beforeToolCall: toolGuard(signal),
        afterToolCall: toolImageSaver(attDir),
      },
      // 工具一個一個執行：避免建資料夾和搬檔搶先後、同時出現兩張確認卡（spikes/12；暫停時下一個也不會先跑，技術驗證 21 P5）
      toolCallConcurrency: 1,
      modelSettings: { maxOutputTokens: OUTPUT_MAX_TOKENS },
      ...(providerOptions ? { providerOptions } : {}),
    };
    // 記下這個回答（技術驗證 49、10 §6.3）：結束時紀錄裡有它就拿掉；App 被關掉時留著，重開後是「沒回答完 · 重試」
    // 計時登記在這裡、跟下面的 try 之間沒有 await：前面準備時出錯（附件、MCP 連線）不會留下計時和外部內容的標記（全面檢查 01-12）
    this.timings.set(runId, timing);
    this.running.start(recordOf(runId, threadId, args.resourceId, q, startedAt));
    let outcome: RunOutcome | undefined;
    try {
      const open = () => this.openStream(runId, args, start, options, t);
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
      this.running.end(runId, await this.unsavedEnd(threadId, args.resourceId, since.run, outcome, signal.aborted));
      this.live.delete(runId);
      // 暫停中的回答留著，接回時接著記
      if (outcome?.state !== 'suspended') this.timings.delete(runId);
    }
  }

  /** 排進去、還沒開始的回答（ChatQueue 的 queued）：先記下來，App 關掉時還在 */
  readonly queued = ({ runId, threadId, args }: { runId: string; threadId: string; args: AgentChatSendArgs }) =>
    this.running.start(
      recordOf(runId, threadId, args.resourceId, {
        text: args.text,
        attachments: args.attachments ?? [],
        asked: askedOf(args),
      }),
    );
  /** 排隊中就取消的回答 */
  readonly dropped = (runId: string) => this.running.end(runId);

  /**
   * 這一段結束：紀錄裡沒有這個回答時，怎麼結束的（出錯、停止）；做完、暫停等確認、紀錄裡有這個回答的不用記。
   * outcome 沒有：Runner 丟了例外（佇列送「發生內部錯誤」，按了停止的算停止）
   */
  private async unsavedEnd(
    threadId: string,
    resourceId: string,
    since: number | undefined,
    outcome: RunOutcome | undefined,
    aborted: boolean,
  ): Promise<AnswerEnd | undefined> {
    const end: AnswerEnd | undefined = !outcome
      ? aborted
        ? { kind: 'stopped' }
        : { kind: 'error', category: 'internal', message: INTERNAL_ERROR.message }
      : outcome.state === 'stopped'
        ? { kind: 'stopped' }
        : outcome.state === 'failed'
          ? { kind: 'error', ...(outcome.error ?? { category: 'internal', message: INTERNAL_ERROR.message }) }
          : undefined;
    if (!end) return undefined;
    const saved = await messagesSince(this.memory, threadId, resourceId, since).catch(() => []);
    return saved.some((m) => m.role === 'assistant') ? undefined : end;
  }

  /** 暫停時存在對話 metadata 的時間（App 重開後接回用） */
  private async pendingTiming(threadId: string, runId: string): Promise<TimingState | undefined> {
    const thread = await this.memory.getThreadById({ threadId });
    const saved = (thread?.metadata?.pendingTiming as Record<string, TimingState> | undefined)?.[runId];
    return saved?.steps ? saved : undefined;
  }
  /**
   * 接回：看暫停在哪一種（Mastra 的 listSuspendedRuns）、實際的決定，送出「使用者已回覆」。
   * 在建工具之前做：建工具可能要等 MCP 連線（toolsFor），畫面不用等它才知道按到了
   */
  private async decide(
    runId: string,
    threadId: string,
    args: AgentChatSendArgs,
    { toolCallId, reply }: ResumeReply,
    describe: Describe,
    out: (body: ChatEventBody) => void,
  ): Promise<Decided> {
    const { runs } = await this.assistant.listSuspendedRuns({ threadId, resourceId: args.resourceId });
    const call = runs.find((r) => r.runId === runId)?.toolCalls.find((c) => c.toolCallId === toolCallId);
    const toolName = String(call?.toolName ?? '');
    // 只有需確認等級的執行前確認接受「一律允許」；危險等級、工具執行中的卡當成只允許這一次
    // （等級只有「一律允許」要看；停止、拒絕不算，接回停止時不碰檔案）
    const always = reply.decision === 'allowAlways';
    const level = always && call?.requiresApproval ? (await describe(toolName, call.args))?.level : undefined;
    const decision = always && level !== 'confirm' ? 'allow' : reply.decision;
    if (decision === 'allowAlways') await this.confirmations.remember(threadId, toolName);
    // 「使用者已回覆」：實際的決定；停止不送（04 §7）
    if (decision !== 'stopped') {
      out({ type: 'userResponded', toolCallId, decision });
      if (decision !== 'deny') out({ type: 'state', state: 'usingTool' });
    }
    return { toolCallId, reply: { ...reply, decision }, call };
  }

  /**
   * 這一段的串流：第一段是送出使用者那則；接回照暫停在哪一種（decide）：
   * 執行前的確認 → approveToolCall / declineToolCall（拒絕的原因交給模型；等的時候按停止也是拒絕，原因是「使用者已停止」）；
   * 工具執行中的卡（suspend）→ resumeStream 把回覆交給工具
   */
  private async openStream(
    runId: string,
    args: AgentChatSendArgs,
    /** 第一段：使用者那則（附件標記＋使用者的話）；接回：使用者的決定 */
    start: { input: UserInput } | Decided,
    options: Record<string, unknown>,
    t: Translator,
  ) {
    if (!('reply' in start)) return this.assistant.stream(start.input, options as never);
    const { toolCallId, reply, call } = start;
    const { decision } = reply;
    // 工具執行中的卡：把回覆交給工具（Mastra 再執行一次工具）。等的時候按了停止：工具不會再執行（beforeToolCall 擋下來），
    // MCP 伺服器上等答案的遠端工作在這裡取消
    if (!call?.requiresApproval) {
      if (decision === 'stopped') this.mcp?.cancelParked(call?.suspendPayload, args.resourceId);
      return this.assistant.resumeStream(reply, { ...options, toolCallId } as never);
    }
    if (decision === 'allow' || decision === 'allowAlways')
      return this.assistant.approveToolCall({ ...options, runId, toolCallId } as never);
    t.declineReason = decision === 'stopped' ? STOP_REASON : DENY_REASON;
    return this.assistant.declineToolCall({ ...options, runId, toolCallId, reason: t.declineReason } as never);
  }

  /**
   * 這次回答的 Workspace（09 §24）：助理的資料夾、授權資料夾、這段對話的 /附件；這個個人檔案有啟用 MCP 伺服器時加上 MCP 的工作資料夾
   * /MCP輸出（技術驗證 27；裡面有東西才掛）；都沒有就不掛。
   * 回答、接回時判斷按了什麼、App 重開後還原確認卡都用這個，算確認卡的樹都一樣
   */
  private workspaceFor(
    threadId: string,
    a: Pick<AgentChatSendArgs, 'folders' | 'ownFolder' | 'appDataDir' | 'mcpServers' | 'resourceId'>,
  ) {
    // 這個個人檔案的 /MCP輸出（UI-36：每個個人檔案一份）
    const mcpDir = a.mcpServers?.length ? this.mcp?.outputDir(a.resourceId) : undefined;
    return buildWorkspace({
      folders: a.folders,
      ownFolder: a.ownFolder,
      attachmentDir: attachmentsDir(a.appDataDir, threadId),
      ...(mcpDir ? { mcpDir } : {}),
      stillAllowed: (dir) => this.grantedFolders.get(a.resourceId)?.includes(dir) ?? true,
      ...(this.shrinkImage ? { shrink: this.shrinkImage } : {}),
    });
  }

  /** Main 送來：這個個人檔案現在的授權資料夾（設定頁加入、移除後，全面檢查 13） */
  setFolders(resourceId: string, folders: readonly string[]): void {
    this.grantedFolders.set(resourceId, [...folders]);
  }

  /** 任務、Skill、刪除檔案的工具向 Main 發請求：附上送出訊息的個人檔案和對話 */
  private mainRequest(resourceId: string, threadId: string) {
    return async (fn: string, a: Record<string, unknown>) => {
      if (!this.bridge) throw new UserError('目前無法使用這個功能，請重試');
      return this.bridge.request(fn, { ...a, resourceId, threadId });
    };
  }

  /**
   * 執行前要不要問、確認卡的等級、標題和要做什麼：全部的工具同一個地方（07 §3.2），從工具名稱＋參數算出來，不另外存
   * （App 重開後還原確認卡也用這個）。檔案、Workspace 的寫入、刪除任務、權限是「詢問」的 MCP 工具；
   * 讀過外部內容之後再加上改長期記憶；其他的不問。tree：這次回答的資料夾樹（搬到哪裡、會不會蓋掉舊檔要看它）。
   * allow：任務打開的工具，讀過外部內容之後也不改成每次問（UI-41）；還原確認卡時不用（打開的工具本來就不會有卡）
   */
  private askFor(
    resourceId: string,
    threadId: string,
    run: Pick<RunTiming, 'state'> | undefined,
    tree: FilesWorkspace['filesystem'],
    allow: readonly string[] = [],
  ): Describe {
    const request = this.mainRequest(resourceId, threadId);
    // 這次提問用過 MCP 工具之後，需確認的每次都問（UI-27）；記號跟著暫停的狀態存，還原的卡照樣算
    const external = () => !!run?.state.external;
    return afterExternal(
      describeWith([
        fileToolAsk(tree),
        workspaceToolAsk(tree),
        taskToolAsk(request),
        skillToolAsk(request),
        ...(this.mcp ? [this.mcp.ask(resourceId)] : []),
        (toolName, args) => (external() ? memoryToolAsk(toolName, args) : undefined),
      ]),
      external,
      allow,
    );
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
    let lastToolCall: string | null = null;
    let sawText = false;
    // 這一步的文字、工具，和開始時有幾段思考：Mastra 整步拿掉的那一步，思考秒數也不算（UI-21）
    const timing = this.timings.get(runId);
    let stepText = '';
    let stepTools: string[] = [];
    let stepThinks = 0;
    // 還沒做完的這一步已經顯示的內容：記進「正在回答」，App 被關掉時重開後還看得到（Mastra 只在一步做完時存，2026-12-15）
    let soFar = new StepParts(timing, 0);
    for await (const chunk of stream.fullStream) {
      const c = chunk as {
        type: string;
        payload?: {
          toolCallId?: string;
          toolName?: string;
          args?: unknown;
          result?: unknown;
          text?: string;
          suspendPayload?: unknown;
        };
      };
      if (c.type === 'step-start') {
        stepReasoning = '';
        stepText = '';
        stepTools = [];
        stepThinks = timing?.state.thinks?.length ?? 0;
        soFar = new StepParts(timing, stepThinks);
      }
      if (c.type === 'reasoning-delta') stepReasoning += String(c.payload?.text ?? '');
      if (c.type === 'text-delta' && c.payload?.text) {
        sawText = true;
        stepText += c.payload.text;
      }
      if (c.type === 'tool-call') {
        const id = String(c.payload?.toolCallId ?? '');
        stepTools.push(String(c.payload?.toolName));
        // Mastra 不會存的工具（記憶）：記在這個回答的狀態，回答結束後寫進 metadata
        if (HIDDEN_BY_MASTRA.has(String(c.payload?.toolName)) && timing)
          (timing.state.hidden ??= []).push({
            toolCallId: id,
            toolName: String(c.payload?.toolName),
            args: c.payload?.args ?? {},
            after: lastToolCall,
            afterText: sawText,
          });
        lastToolCall = id;
      }
      if (c.type === 'tool-result') {
        const h = timing?.state.hidden?.find((x) => x.toolCallId === String(c.payload?.toolCallId));
        if (h) h.result = c.payload?.result;
      }
      // 讀了外部內容（MCP 工具的結果；出錯時伺服器回的字也交給模型，一樣算）：這次提問之後需確認的每次都問（UI-27）
      if (
        (c.type === 'tool-result' || c.type === 'tool-error') &&
        this.mcp?.owns(String(c.payload?.toolName ?? ''), args.resourceId) &&
        timing
      )
        timing.state.external = true;
      if (
        c.type === 'tool-result' &&
        typeof c.payload?.result === 'string' &&
        c.payload.result.startsWith(ABORTED_PREFIX)
      )
        abortedCalls.add(String(c.payload.toolCallId));
      if (c.type === 'step-finish') {
        this.onStepFinish?.(stepFinishInfo(chunk));
        if (stepTools.length && stepTools.every((n) => HIDDEN_BY_MASTRA.has(n)) && !stepText.trim())
          timing?.dropThinksFrom(stepThinks);
      }
      // 執行前要問使用者：卡片的等級、標題、要做什麼從工具呼叫算出來
      if (c.type === 'tool-call-approval') {
        const call = { toolName: c.payload?.toolName, args: c.payload?.args };
        const ask = await describe(String(call.toolName ?? ''), call.args);
        for (const body of t.ask(String(c.payload?.toolCallId ?? ''), askCard(ask, call))) out(body);
      }
      // 工具執行中要問使用者（Mastra 的 suspend：可以改內容的卡、MCP 登入、填資料）：卡片是暫停時存的（技術驗證 21）
      if (c.type === 'tool-call-suspended') {
        const card = approvalCard(
          c.payload?.suspendPayload,
          { toolName: c.payload?.toolName },
          !!timing?.state.external,
        );
        for (const body of t.ask(String(c.payload?.toolCallId ?? ''), card)) out(body);
      }
      for (const body of t.push(chunk as never)) {
        if (body.type === 'organize') this.onOrganize?.(body.phase);
        out(body);
        soFar.see(body);
      }
      if (c.type === 'step-finish') this.running.stepDone(runId);
      else if (soFar.parts.length) this.running.progress(runId, soFar);
    }
    // 按停止時：Mastra 不等工具結束就結束串流；等工具真的做完，再把真正做到哪裡送給畫面
    await Promise.allSettled([...inflight]);
    for (const id of abortedCalls)
      if (realResults.has(id))
        out({ type: 'toolResult', toolCallId: id, ...toolResultForScreen({ ok: realResults.get(id) }) });
    let outcome = t.outcome();
    // 整理之前的對話時按停止：Mastra 直接結束串流，不送 abort（技術驗證 52 E3），一樣算「已停止」
    if ((options.abortSignal as AbortSignal | undefined)?.aborted && outcome.state === 'done')
      outcome = { state: 'stopped', reason: 'stopped', ...(outcome.usage ? { usage: outcome.usage } : {}) };
    // 收尾出錯不影響已經完成的回答（只記錯誤種類）
    return afterRun(
      this.memory,
      this.timings.get(runId),
      runId,
      threadId,
      args,
      outcome,
      since,
      realResults,
      abortedCalls,
      stepReasoning,
    ).catch((err: unknown) => {
      this.onError?.(err);
      return outcome;
    });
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
   * 執行前的確認：卡片從工具呼叫算（要 MCP 設定、Main 查任務；資料夾樹用 Main 給的這個個人檔案現在的資料夾建）；
   * 工具執行中的卡：暫停時存的（suspendPayload）。
   * 附上暫停前的秒數和確認的決定（暫停時存在對話的 metadata），Main 還原畫面時接著顯示。
   * Main 沒給的個人檔案（已經刪掉，它的對話也刪了）不列
   */
  async suspendedRuns(a: SuspendedRunsArgs, appDataDir: string): Promise<SuspendedRun[]> {
    const runs = (await this.parked()).flatMap((p) => {
      const places = a.profiles[p.resourceId];
      return places ? [{ ...p, places }] : [];
    });
    return Promise.all(
      runs.map(async ({ call, places, ...r }): Promise<SuspendedRun> => {
        const pending = await this.pendingTiming(r.threadId, r.runId);
        const run = pending && { state: pending };
        const tree = this.workspaceFor(r.threadId, { ...places, appDataDir, resourceId: r.resourceId }).filesystem;
        const describe = this.askFor(r.resourceId, r.threadId, run, tree);
        const card = call.requiresApproval
          ? askCard(await describe(String(call.toolName ?? ''), call.args), call)
          : approvalCard(call.suspendPayload, call, !!pending?.external);
        // 在等確認的那一步還沒結束（畫面另外補上），不算
        const steps = Object.fromEntries(Object.entries(pending?.steps ?? {}).filter(([id]) => id !== r.toolCallId));
        return { ...r, ...card, ...(pending ? { timing: new RunTiming({ ...pending, steps }).result() } : {}) };
      }),
    );
  }
  /** MCP 伺服器的連線（agent-main 設定） */
  mcp?: McpManager;
  /** 向 Main 發請求（agent-main 設定） */
  bridge?: MainBridge;
  /** 太大的圖片請 Main 縮小（agent-main 設定；授權資料夾的圖片用，MCP 的圖在 McpManager 用同一個） */
  shrinkImage?: ShrinkImage;

  /** 收尾出錯時記日誌（agent-main 設定） */
  onError?: (err: unknown) => void;
  /** 每次呼叫模型的計時和大小（agent.log，只有數字） */
  onModelCall?: (t: ModelCallTiming) => void;
  /** 每一步結束：結束原因、伺服器原始的原因、token 數（agent.log，不含內容；技術驗證 51） */
  onStepFinish?: (info: StepFinishInfo) => void;
  /** 整理之前的對話開始、結束、失敗（agent.log；技術驗證 52） */
  onOrganize?: (phase: 'start' | 'end' | 'failed') => void;

  /** 這個回答的提問（接回時用）：回答開始之後的第一則使用者訊息，拆出使用者打的字和附件，帶上 metadata 記的 Skill、任務卡 */
  private async questionOf(threadId: string, resourceId: string, from?: number) {
    const m = (await messagesSince(this.memory, threadId, resourceId, from)).find((x) => x.role === 'user');
    if (!m) return { text: '', attachments: [] };
    const asked = m.content.metadata?.asked as AskedWith | undefined;
    return { ...splitAttachments(threadId, textOf(m)), ...(asked ? { asked } : {}) };
  }

  // ---- 長期記憶（07 §6.2）：設定頁查看、修改、清除；作用在送出請求那個個人檔案 ----

  async getMemory(resourceId: string): Promise<string> {
    // 記憶的範圍是個人檔案（resource），對話 ID 不影響，Mastra 的參數一定要給所以給空字串
    return ((await this.memory.getWorkingMemory({ threadId: '', resourceId })) ?? '').trim();
  }

  /** base：設定頁開始編輯時的內容（UI-40），跟現在的不一樣＝這中間助理記了新的事，不存、回 changed */
  async updateMemory(resourceId: string, text: string, base?: string): Promise<MemorySave> {
    if (base !== undefined && (await this.getMemory(resourceId)) !== base.trim()) return 'changed';
    await this.memory.updateWorkingMemory({ threadId: '', resourceId, workingMemory: text.trim() });
    return 'saved';
  }

  // ---- 對話紀錄（03 §2.3） ----

  /** 送出前：對話已經有了的話要是這個個人檔案的（跟讀、刪、改名同一個檢查；新對話這時還沒建） */
  async checkSendTo(threadId: string, resourceId: string): Promise<void> {
    if (await this.memory.getThreadById({ threadId })) await this.owned(threadId, resourceId);
  }

  /** 是這個個人檔案的對話才回傳，不是就丟「找不到這個對話」（刪除、改名、讀之前先查） */
  /**
   * 回答裡的樹裡路徑連結（/下載/報價單.pdf）→ 電腦上的位置（全面檢查）：用這個對話現在的掛載樹，跟檔案工具同一棵
   * （Mastra 原生的 resolveAbsolutePath）；對不到（沒有這個掛載、已經移除授權）是 null
   */
  async resolvePath(a: ResolvePathArgs, appDataDir: string): Promise<string | null> {
    await this.owned(a.threadId, a.resourceId);
    const tree = this.workspaceFor(a.threadId, { ...a, appDataDir }).filesystem;
    if (!tree.getMountPathForPath(a.path)) return null;
    return tree.resolveAbsolutePath(a.path) ?? null;
  }

  async owned(threadId: string, resourceId: string) {
    const t = await this.memory.getThreadById({ threadId });
    if (!t || t.resourceId !== resourceId) throw new UserError(goneText('對話'));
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
        preview: String(m.preview ?? ''),
        ...(m.provider ? { provider: String(m.provider) } : {}),
        ...(m.model ? { model: String(m.model) } : {}),
        ...(m.task && typeof m.task === 'object' ? { task: m.task as ThreadTask } : {}),
      };
    });
  }

  /** 只讀：MCP 工具的圖片在工具做完時已經存好（toolImageSaver），這裡只帶上檔名和網址 */
  async getThread(threadId: string, resourceId: string): Promise<ThreadMessage[]> {
    await this.owned(threadId, resourceId);
    const { messages } = await this.memory.recall({ threadId, resourceId, perPage: false });
    const list = toThreadMessages(threadId, messages as unknown as DbMessage[]);
    // 沒存進紀錄就結束的回答（10 §6.3）：放回原本的位置——它的提問、做到的內容之後，下一個回答的提問之前
    const out = [...list];
    for (const r of this.running.endedIn(threadId)) {
      const msg: ThreadMessage = {
        id: `unsaved-${r.runId}`,
        role: 'assistant',
        text: '',
        createdAt: r.at,
        runId: r.runId,
        unsaved: {
          text: r.text,
          ...(r.attachments?.length ? { attachments: r.attachments } : {}),
          ...(r.asked ? { asked: r.asked } : {}),
        },
        ...(r.end?.kind === 'stopped' ? { stopped: true } : {}),
        ...(r.end?.kind === 'error' ? { error: { category: r.end.category, message: r.end.message } } : {}),
        // 還沒做完的那一步已經顯示的內容（思考、文字、工具）
        ...(r.step ? { parts: r.step.parts, ...(r.step.timing ? { timing: r.step.timing } : {}) } : {}),
      };
      const next = out.findIndex((m) => m.role === 'user' && m.runId !== r.runId && m.createdAt > r.at);
      out.splice(next < 0 ? out.length : next, 0, msg);
    }
    return out;
  }

  async deleteThread(threadId: string, resourceId: string): Promise<void> {
    await this.owned(threadId, resourceId);
    this.running.forgetThread(threadId);
    await this.memory.deleteThread(threadId);
  }

  async renameThread(threadId: string, resourceId: string, title: string): Promise<void> {
    if (!title.trim()) throw new UserError('標題不能空白');
    const t = await this.owned(threadId, resourceId);
    await this.memory.updateThread({
      id: threadId,
      title: title.trim(),
      metadata: { ...(t.metadata ?? {}), titlePinned: true },
    });
  }
}
