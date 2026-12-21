// LLM 提供者的名稱、測試結果、選模型（設定頁和第一次使用共用，06、10 §4.2）
import {
  errText,
  isCustomKind,
  uniqueName,
  type CatalogProvider,
  type ModelChoice,
  type ProviderDraft,
  type ProviderTestResult,
} from '@projecta/shared';
import { useRef, useState } from 'react';
import { api } from './state';

/** 提供者種類的名稱（catalog 還沒讀到時是內部 ID） */
export const kindName = (kind: string, catalog: CatalogProvider[]) => catalog.find((c) => c.id === kind)?.name ?? kind;

/** 沒填名稱時用的名稱：種類的名稱（Ollama 是「本機 Ollama」），跟別的提供者重複就加數字 */
export const defaultProviderName = (kind: string, catalog: CatalogProvider[], taken: readonly string[]) =>
  uniqueName(kind === 'ollama' ? '本機 Ollama' : kindName(kind, catalog), taken);

/** API Key 輸入框的提示：自訂網址的伺服器可以沒有 Key（設定頁和設定精靈同一句，全面檢查 03-30） */
export const keyPlaceholder = (kind: string) =>
  kind === 'openai-compatible' ? '貼上 API Key（沒有可以不填）' : '貼上 API Key';

/** 畫面上的測試結果：測試中、成功（或連得上但沒有模型清單）、失敗；成功時記著查到的模型，跟著「儲存」一起存 */
export type TestState = { st: '' | 'run' } | { st: 'ok'; r: ProviderTestResult } | { st: 'bad'; msg: string };

/**
 * 「測試連線」（設定頁和設定精靈共用）：測畫面上現在填的（還沒存，UI-35）。
 * 測試中改了種類、網址、Key 就呼叫 reset：舊的結果回來時不算（不然查到的模型會跟著新的網址存）
 */
export function useProviderTest() {
  const [test, setTest] = useState<TestState>({ st: '' });
  const no = useRef(0);
  const run = async (d: ProviderDraft) => {
    const n = ++no.current;
    setTest({ st: 'run' });
    const r: TestState = await api.providers.test(d).then(
      (x) => (x.ok ? { st: 'ok', r: x } : { st: 'bad', msg: x.message ?? '連線失敗' }),
      (e: unknown) => ({ st: 'bad', msg: errText(e) }),
    );
    if (n === no.current) setTest(r);
  };
  const reset = () => {
    no.current++;
    setTest({ st: '' });
  };
  return { test, run, reset };
}

/** 「API Key」下面那一行的測試結果：測試中灰字、成功綠字、失敗紅字 */
export const testText = (t: TestState): { cls?: 'okt' | 'err'; text: string } | null =>
  t.st === 'run'
    ? { text: '測試中…' }
    : t.st === 'ok'
      ? {
          cls: 'okt',
          text: t.r.noModelList
            ? '連得上（沒有模型清單，選模型時自己輸入）'
            : `連線成功（${(t.r.ms / 1000).toFixed(1)} 秒）`,
        }
      : t.st === 'bad'
        ? { cls: 'err', text: t.msg }
        : null;

/** 選了一個模型：兩個開關重設成那個模型的預設值（看圖片支援就開，深度思考關） */
export const modelChoice = (providerId: string, model: string, cap?: { vision?: string }): ModelChoice => ({
  providerId,
  model,
  vision: cap?.vision === 'yes',
  reasoning: false,
});

/** 「建議」的模型：放在第一個並預設勾選 */
const RECOMMENDED: Record<string, string> = {
  openai: 'gpt-4.1',
  anthropic: 'claude-sonnet-4-5',
  google: 'gemini-2.5-pro',
  openrouter: 'openrouter/auto',
};

/** 是不是「建議」的模型（設定精靈的「建議」標籤） */
export const isRecommended = (kind: string, model: string): boolean => RECOMMENDED[kind] === model;

/** 選單裡的模型：推薦的在最前面，提供者已停用的排在最後（2026-12-08） */
export function modelsFor(kind: string, catalog: CatalogProvider[], serverModels?: string[]): string[] {
  if (isCustomKind(kind)) return serverModels ?? [];
  const models = catalog.find((c) => c.id === kind)?.models ?? [];
  const all = [...models.filter((m) => !m.deprecated), ...models.filter((m) => m.deprecated)].map((m) => m.id);
  const rec = RECOMMENDED[kind];
  return rec && all.includes(rec) ? [rec, ...all.filter((m) => m !== rec)] : all;
}

/** 模型在選單裡的名稱：提供者已停用的後面加「（已停用）」（Mastra 模型資料的 deprecatedModels） */
export function modelLabel(kind: string, catalog: CatalogProvider[], model: string): string {
  const dep = catalog.find((c) => c.id === kind)?.models.find((m) => m.id === model)?.deprecated;
  return dep ? `${model}（已停用）` : model;
}
