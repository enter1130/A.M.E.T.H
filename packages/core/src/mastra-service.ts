// Agent 的核心（第 2 階段）：用 Mastra 產生回答、管理對話紀錄、測試連線、提供者清單
// 規格：docs/05（Agent Loop）、06（LLM）、03 §2.3（threads、providers）、04（事件）
import path from 'node:path';
import fs from 'node:fs';
import { Agent, type AgentExecutionOptions } from '@mastra/core/agent';
import {
  ModelRouterLanguageModel,
  PROVIDER_REGISTRY,
  getModelReasoningOptions,
  modelSupportsAttachments,
} from '@mastra/core/llm';
import { APICallError, wrapLanguageModel } from 'ai';
import { noopLogger } from '@mastra/core/logger';
import { createTool } from '@mastra/core/tools';
import { Memory } from '@mastra/memory';
import { LibSQLStore } from '@mastra/libsql';
import { z } from 'zod';
import {
  isCustomKind,
  OLLAMA_DEFAULT_URL,
  type AgentChatSendArgs,
  type Capability,
  type CatalogProvider,
  type LlmConfig,
  type ProviderTestResult,
  type ThreadMessage,
  type ThreadSummary,
} from '@projecta/shared';
import type { Runner } from './chat-queue.js';
import { classifyError, maskSecrets } from './errors.js';
import { Translator } from './translate.js';

/** 常用的提供者放最上面（06 §4） */
export const POPULAR = ['openai', 'anthropic', 'google', 'openrouter'] as const;

const INSTRUCTIONS = '你是使用者的個人助理。用繁體中文（台灣用語）回答，除非使用者用其他語言。回答簡潔、有條理。';
const TITLE_INSTRUCTIONS =
  '根據使用者的第一則訊息，用繁體中文產生 4～12 個字的對話標題。只回標題本身，不要標點、引號或說明。';
const STOPPED_MARK = '（已停止）';
const MODELS_LOOKUP_MS = 5_000;

export interface ServiceOptions {
  dataDir: string;
  /** 只有測試模式：多一個測試用工具（讓自動測試能觸發「步數上限」） */
  debugTools?: boolean;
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

/**
 * 產生這次回答用的模型。錯誤在進到 Mastra 之前先清掉：
 * Mastra 會把原始錯誤（含提供者的回應內容，例如「Incorrect API key provided: <Key>」）存進資料庫，
 * 事後再改也還留在 SQLite 的 WAL 檔裡，所以要在源頭處理（03 §4「Key 不寫檔」）。保留狀態碼和能不能重試。
 */
export function createModel(llm: LlmConfig) {
  const secrets = [llm.apiKey, ...Object.values(llm.headers ?? {})];
  const clean = (e: unknown): unknown => {
    if (APICallError.isInstance(e))
      return new APICallError({
        message: maskSecrets(e.message, secrets),
        url: '',
        requestBodyValues: {},
        ...(e.statusCode !== undefined ? { statusCode: e.statusCode } : {}),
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
      wrapStream: async ({ doStream }) => {
        try {
          const r = await doStream();
          return {
            ...r,
            stream: r.stream.pipeThrough(
              new TransformStream({
                transform(part, c) {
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
  if (!llm.reasoning || isCustomKind(llm.kind)) return undefined;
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

/** 每次呼叫 LLM 附上現在的時間、時區、稱呼（05「附上現在的時間」、10 §6.5）；不存進對話紀錄 */
export function runInstructions(nickname: string, now = new Date()): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const time = new Intl.DateTimeFormat('zh-TW', { dateStyle: 'full', timeStyle: 'short', timeZone: tz }).format(now);
  const lines = [INSTRUCTIONS, `現在時間：${time}（時區 ${tz}）。`];
  if (nickname.trim()) lines.push(`使用者希望你稱呼他「${nickname.trim()}」。`);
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

export class MastraService {
  readonly memory: Memory;
  private readonly debugTools: boolean;

  constructor(o: ServiceOptions) {
    fs.mkdirSync(o.dataDir, { recursive: true });
    // libsql 的檔案路徑用正斜線（技術驗證 #8）
    const url = 'file:' + path.join(o.dataDir, 'assistant.db').replace(/\\/g, '/');
    this.memory = new Memory({
      storage: new LibSQLStore({ id: 'assistant', url }),
      // emitEvent：「結束」會等標題存好才送出，畫面在結束後重讀清單就有標題（spikes/10）
      options: { generateTitle: { emitEvent: true, instructions: TITLE_INSTRUCTIONS } },
    });
    this.debugTools = !!o.debugTools;
  }

  private agentFor(llm: LlmConfig): Agent {
    const agent = new Agent({
      id: 'assistant',
      name: 'assistant',
      instructions: INSTRUCTIONS,
      model: createModel(llm),
      memory: this.memory,
      ...(this.debugTools ? { tools: { ping: PING_TOOL } } : {}),
    });
    // Mastra 自己的日誌會把整個請求（含對話內容）印到主控台，關掉（spikes/10 發現）
    agent.__setLogger(noopLogger);
    return agent;
  }

  /** 產生一次回答（交給 ChatQueue） */
  readonly runner: Runner<AgentChatSendArgs> = async ({ args, threadId, signal, out }) => {
    const { llm } = args;
    const t = new Translator({
      secrets: [llm.apiKey, ...Object.values(llm.headers ?? {})],
      ...(isCustomKind(llm.kind) ? { customUrl: llm.url ?? '' } : {}),
    });
    const providerOptions = reasoningOptions(llm);
    const before = await this.messageIds(threadId, args.resourceId);
    const stream = await this.agentFor(llm).stream(args.text, {
      memory: { thread: threadId, resource: args.resourceId },
      instructions: runInstructions(args.nickname),
      maxSteps: args.maxSteps,
      abortSignal: signal,
      ...(providerOptions ? { providerOptions } : {}),
    });
    for await (const chunk of stream.fullStream) for (const body of t.push(chunk as never)) out(body);
    const outcome = t.outcome();
    // 收尾出錯不影響已經完成的回答（只記錯誤種類）
    await this.afterRun(threadId, args, outcome.reason === 'stopped', before).catch((err: unknown) =>
      this.onError?.(err),
    );
    return outcome;
  };

  /** 收尾出錯時記日誌（agent-main 設定） */
  onError?: (err: unknown) => void;

  private async messageIds(threadId: string, resourceId: string): Promise<Set<string>> {
    if (!(await this.memory.getThreadById({ threadId }))) return new Set();
    const { messages } = await this.memory.recall({ threadId, resourceId, perPage: false });
    return new Set(messages.map((m) => m.id));
  }

  /**
   * 回答結束後（只動「這次」新增的訊息）：
   * - 錯誤：Mastra 會把原始錯誤（含回應內容，可能有 Key）存進資料庫 → 只留分類需要的欄位，並遮掉 Key（03 §4「不寫檔」）
   * - 停止：部分回答標「（已停止）」
   * - 記下最後一則回答的開頭、模型、第一則提問（標題還沒產生時的暫用標題），給側欄清單用
   */
  private async afterRun(
    threadId: string,
    args: AgentChatSendArgs,
    stopped: boolean,
    before: Set<string>,
  ): Promise<void> {
    const thread = await this.memory.getThreadById({ threadId });
    if (!thread) return;
    const { messages } = await this.memory.recall({ threadId, resourceId: args.resourceId, perPage: false });
    const all = messages as unknown as DbMessage[];
    const secrets = [args.llm.apiKey, ...Object.values(args.llm.headers ?? {})];
    const mine = all.filter((m) => !before.has(m.id) && m.role === 'assistant');
    const fixes = new Map<string, DbMessage['content']>();
    for (const m of mine) {
      if (!(m.content.parts ?? []).some((p) => p.type === 'error')) continue;
      const parts = (m.content.parts ?? []).map((p) => {
        if (p.type !== 'error' || !p.error) return p;
        const e = p.error as { name?: string; message?: string; statusCode?: number };
        return {
          type: 'error',
          error: { name: e.name, statusCode: e.statusCode, message: maskSecrets(String(e.message ?? ''), secrets) },
        } as DbPart;
      });
      fixes.set(m.id, { ...m.content, parts });
    }
    const last = mine.at(-1);
    if (stopped && last) {
      const parts = [...((fixes.get(last.id) ?? last.content).parts ?? [])];
      const i = parts.map((p) => p.type).lastIndexOf('text');
      if (i >= 0) parts[i] = { ...parts[i]!, text: (parts[i]!.text ?? '') + STOPPED_MARK };
      else parts.push({ type: 'text', text: STOPPED_MARK });
      fixes.set(last.id, {
        ...last.content,
        parts,
        content: (last.content.content ?? '') + STOPPED_MARK,
        metadata: { ...last.content.metadata, stopped: true },
      });
    }
    if (fixes.size)
      await this.memory.updateMessages({
        messages: [...fixes].map(([id, content]) => ({ id, content: content as never })),
      });
    const lastAnswer = [...all].reverse().find((m) => m.role === 'assistant');
    const preview = lastAnswer ? plainText(textOf(lastAnswer).replace(STOPPED_MARK, '')).slice(0, 80) : '';
    const meta = thread.metadata ?? {};
    await this.memory.updateThread({
      id: threadId,
      title: thread.title ?? '',
      metadata: {
        ...meta,
        preview,
        firstText: meta.firstText ?? args.text.slice(0, 40),
        provider: meta.provider ?? args.llm.providerName,
        model: meta.model ?? args.llm.model,
      },
    });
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
        title: t.title || String(m.firstText ?? ''),
        createdAt: new Date(t.createdAt).toISOString(),
        updatedAt: new Date(t.updatedAt).toISOString(),
        preview: String(m.preview ?? ''),
        ...(m.provider ? { provider: String(m.provider) } : {}),
        ...(m.model ? { model: String(m.model) } : {}),
      };
    });
  }

  async getThread(threadId: string, resourceId: string): Promise<ThreadMessage[]> {
    await this.owned(threadId, resourceId);
    const { messages } = await this.memory.recall({ threadId, resourceId, perPage: false });
    return (messages as unknown as DbMessage[])
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map((m) => {
        const parts = m.content.parts ?? [];
        const stopped = m.content.metadata?.stopped === true;
        const err = parts.find((p) => p.type === 'error')?.error;
        const reasoning = parts
          .filter((p) => p.type === 'reasoning')
          .map((p) => p.reasoning ?? p.details?.map((d) => d.text ?? '').join('') ?? p.text ?? '')
          .join('');
        const msg: ThreadMessage = {
          id: m.id,
          role: m.role as 'user' | 'assistant',
          text: stopped ? textOf(m).replace(STOPPED_MARK, '') : textOf(m),
          createdAt: new Date(m.createdAt).toISOString(),
        };
        if (reasoning) msg.reasoning = reasoning;
        if (stopped) msg.stopped = true;
        if (err) {
          const c = classifyError(err);
          msg.error = { category: c.category, message: c.message };
        }
        return msg;
      });
  }

  async deleteThread(threadId: string, resourceId: string): Promise<void> {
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
    const models = isCustomKind(llm.kind) ? await listServerModels(llm) : undefined;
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
    const t = new Translator({
      secrets: [llm.apiKey, ...Object.values(llm.headers ?? {})],
      ...(isCustomKind(llm.kind) ? { customUrl: llm.url ?? '' } : {}),
    });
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
      const c = classifyError(err, { secrets: [llm.apiKey] });
      error = { category: c.category, message: c.message };
    }
    const ms = Date.now() - t0;
    return { ok: !error, ms, ...(error ?? {}), ...(models ? { models } : {}) };
  }

  /** 提供者和模型清單（06 §5），從 Mastra 內建資料讀 */
  catalog(): CatalogProvider[] {
    const reg = PROVIDER_REGISTRY as unknown as Record<
      string,
      { name: string; models: string[]; modelReleaseDates?: Record<string, string> }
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

/** 測試連線用哪個模型：已選的 → 伺服器上的第一個 → 常用提供者的便宜模型 → 清單上第一個（設定精靈先測試、後選模型） */
const TEST_MODELS: Record<string, string> = {
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-haiku-4-5',
  google: 'gemini-2.5-flash',
  openrouter: 'openai/gpt-4.1-mini',
};
export function pickTestModel(llm: LlmConfig, serverModels?: string[]): string {
  if (llm.model) return llm.model;
  if (serverModels?.[0]) return serverModels[0];
  if (isCustomKind(llm.kind)) return '';
  const list = (PROVIDER_REGISTRY as unknown as Record<string, { models: string[] }>)[llm.kind]?.models ?? [];
  const preferred = TEST_MODELS[llm.kind];
  return preferred && list.includes(preferred) ? preferred : (list[0] ?? '');
}

/** 側欄的回答開頭：拿掉 Markdown 符號（粗體、標題、程式碼、表格），換行變空格 */
export function plainText(md: string): string {
  return md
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

/** OpenAI 相容的 GET <網址>/models；查不到就回 undefined（不算失敗），最多等 5 秒 */
async function listServerModels(llm: LlmConfig): Promise<string[] | undefined> {
  const base = (llm.url || (llm.kind === 'ollama' ? OLLAMA_DEFAULT_URL : '')).replace(/\/+$/, '');
  if (!base) return undefined;
  try {
    const r = await fetch(base + '/models', {
      headers: { ...(llm.apiKey ? { authorization: `Bearer ${llm.apiKey}` } : {}), ...(llm.headers ?? {}) },
      signal: AbortSignal.timeout(MODELS_LOOKUP_MS),
    });
    if (!r.ok) return undefined;
    const j = (await r.json()) as { data?: { id?: string }[] };
    const ids = (j.data ?? []).map((d) => d.id).filter((x): x is string => typeof x === 'string');
    return ids.length ? ids : undefined;
  } catch {
    return undefined;
  }
}
