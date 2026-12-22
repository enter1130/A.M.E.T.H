// 提供者清單、測試連線用哪個模型（06 §2、§4）：不用假 LLM 伺服器（全面檢查 06-32 從 mastra-service.test.ts 搬出來）
import { describe, expect, it } from 'vitest';
import { PROVIDER_REGISTRY } from '@mastra/core/llm';
import type { LlmConfig } from '@projecta/shared';
import { catalog, pickTestModel } from './providers.js';

describe('提供者清單', () => {
  it('提供者清單：常用的在最上面，最後是 Ollama 和 OpenAI 相容', () => {
    const c = catalog();
    expect(c.slice(0, 6).map((p) => p.id)).toEqual([
      'openai',
      'anthropic',
      'google',
      'openrouter',
      'ollama',
      'openai-compatible',
    ]);
    expect(c.length).toBeGreaterThan(100);
    const anth = c.find((p) => p.id === 'anthropic')!;
    expect(anth.models.length).toBeGreaterThan(0);
    // 已停用的模型照 Mastra 模型資料的 deprecatedModels 標出來，其他的不標
    const reg = (PROVIDER_REGISTRY as unknown as Record<string, { deprecatedModels?: string[] }>).openai!;
    const openai = c.find((p) => p.id === 'openai')!;
    expect(openai.models.filter((m) => m.deprecated).map((m) => m.id)).toEqual(
      openai.models.map((m) => m.id).filter((m) => reg.deprecatedModels?.includes(m)),
    );
    expect(openai.models.some((m) => m.deprecated)).toBe(true);
  });
});

describe('測試連線用哪個模型', () => {
  const base: LlmConfig = { kind: 'anthropic', providerName: 'A', model: '', vision: false, reasoning: false };
  it('已選模型就用選的', () => expect(pickTestModel({ ...base, model: 'm1' })).toBe('m1'));
  it('常用提供者還沒選模型：用便宜的模型（設定精靈先測試、後選模型）', () => {
    expect(pickTestModel(base)).toBe('claude-haiku-4-5');
    expect(pickTestModel({ ...base, kind: 'openai' })).toBe('gpt-4.1-mini');
  });
  it('其他內建提供者：清單上第一個', () => expect(pickTestModel({ ...base, kind: 'groq' })).not.toBe(''));
  it('自訂網址：伺服器上的第一個；查不到就空白', () => {
    expect(pickTestModel({ ...base, kind: 'openai-compatible' }, ['x', 'y'])).toBe('x');
    expect(pickTestModel({ ...base, kind: 'openai-compatible' })).toBe('');
  });
});
