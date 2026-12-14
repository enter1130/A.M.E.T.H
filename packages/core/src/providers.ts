// LLM 提供者（06）：測試連線、提供者和模型清單（Mastra 內建資料）、自訂網址查伺服器上的模型
import { Agent } from '@mastra/core/agent';
import { PROVIDER_REGISTRY, getModelReasoningOptions, modelSupportsAttachments } from '@mastra/core/llm';
import { noopLogger } from '@mastra/core/logger';
import {
  CONTEXT_TOKENS_RANGE,
  isCustomKind,
  OLLAMA_DEFAULT_URL,
  type Capability,
  type CatalogProvider,
  type LlmConfig,
  type ProviderTestResult,
} from '@projecta/shared';
import { classifyError } from './errors.js';
import { createModel, secretsOf, translatorFor } from './model.js';

/** 常用的提供者放最上面（06 §4） */
const POPULAR = ['openai', 'anthropic', 'google', 'openrouter'] as const;
/** 查伺服器上的模型最多等多久 */
const MODELS_LOOKUP_MS = 5_000;

/** 測試連線：送一個很短的請求；自訂網址順便查 <網址>/models（09 §6 決定 ②） */
export async function testProvider(llm: LlmConfig): Promise<ProviderTestResult> {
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
      for (const e of t.push(c as never)) if (e.type === 'error') error = { category: e.category, message: e.message };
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
export function catalog(): CatalogProvider[] {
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

/** 常用提供者測試連線用的便宜模型（pickTestModel） */
const TEST_MODELS: Record<string, string> = {
  openai: 'gpt-4.1-mini',
  anthropic: 'claude-haiku-4-5',
  google: 'gemini-2.5-flash',
  openrouter: 'openai/gpt-4.1-mini',
};

/** 測試連線用哪個模型：已選的 → 伺服器上的第一個 → 常用提供者的便宜模型 → 清單上第一個（設定精靈先測試、後選模型） */
export function pickTestModel(llm: LlmConfig, serverModels?: string[]): string {
  if (llm.model) return llm.model;
  if (serverModels?.[0]) return serverModels[0];
  if (isCustomKind(llm.kind)) return '';
  const list = (PROVIDER_REGISTRY as unknown as Record<string, { models: string[] }>)[llm.kind]?.models ?? [];
  const preferred = TEST_MODELS[llm.kind];
  return preferred && list.includes(preferred) ? preferred : (list[0] ?? '');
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
