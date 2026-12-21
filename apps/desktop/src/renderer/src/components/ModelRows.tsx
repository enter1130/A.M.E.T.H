// 「LLM 提供者」「模型」兩列（2026-12-18 使用者決定改成兩段）：第一列選 LLM 提供者，第二列選那個提供者的模型；
// 伺服器沒有模型清單的提供者，第二列是輸入框（離開欄位就算選好）。換提供者時還沒選，選了模型才算。
// 助理設定頁（選了就存）和新增個人檔案的表單（按「建立」才存，UI-39）共用
import { useState } from 'react';
import { isCustomKind, type CatalogProvider, type ModelChoice, type ProviderInfo } from '@projecta/shared';
import { type AppState } from '../state';
import { modelChoice } from '../providers';
import { modelLabel, modelsFor } from './Onboarding';
import { Lbl } from './controls';

/** 提供者的 Key 有問題（08F-7）：要到「LLM 提供者」補，原因寫在提供者那一列下面 */
const keyProblem = (p?: ProviderInfo) =>
  !p
    ? ''
    : p.keyNeedsReentry
      ? `「${p.name}」的 API Key 需要重新輸入，到「LLM 提供者」設定`
      : !isCustomKind(p.kind) && !p.hasKey
        ? `「${p.name}」還沒有 API Key，到「LLM 提供者」設定`
        : '';

/**
 * value：現在選的；onChoose：選了一個模型（兩個開關重設成那個模型的預設值），回傳做成了沒有——做成了畫面才跟著換。
 * pick：一開始先選好的提供者（助理設定 → 新增好的提供者，08F-8）
 */
export function ModelRows(p: {
  s: AppState;
  catalog: CatalogProvider[];
  value: ModelChoice | null;
  err: string;
  pick?: string;
  onChoose: (choice: ModelChoice) => Promise<boolean>;
}) {
  /** 在這裡換了、還沒選模型的提供者 */
  const [sel, setSel] = useState<string | undefined>(p.pick);
  const byId = (id?: string) => p.s.providers.find((x) => x.id === id);
  const capOf = (pv?: ProviderInfo, m?: string) =>
    p.catalog.find((c) => c.id === pv?.kind)?.models.find((x) => x.id === m);
  /** 畫面上選的提供者：這裡換過的，沒換過是現在選的 */
  const shown = byId(sel) ?? byId(p.value?.providerId);
  const list = shown ? modelsFor(shown.kind, p.catalog, shown.models) : [];
  /** 現在選的模型（選的提供者就是現在的才有） */
  const mine = p.value && shown && p.value.providerId === shown.id ? p.value.model : '';
  const choose = (model: string) =>
    shown && void p.onChoose(modelChoice(shown.id, model, capOf(shown, model))).then((ok) => ok && setSel(undefined));
  return (
    <>
      <div className="gr">
        <Lbl err={keyProblem(shown)}>LLM 提供者</Lbl>
        <select value={shown?.id ?? ''} onChange={(e) => setSel(e.target.value)}>
          {!shown && <option value="">選擇提供者</option>}
          {p.s.providers.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
      </div>
      {shown && list.length > 0 && (
        <div className="gr">
          <Lbl err={p.err}>模型</Lbl>
          <select value={mine} onChange={(e) => e.target.value && choose(e.target.value)}>
            {!mine && <option value="">選擇模型</option>}
            {/* 以前自己輸入、不在清單上的模型：照樣列出來，看得到現在用的是哪個 */}
            {mine && !list.includes(mine) && <option value={mine}>{mine}</option>}
            {list.map((m) => (
              <option key={m} value={m}>
                {modelLabel(shown.kind, p.catalog, m)}
              </option>
            ))}
          </select>
        </div>
      )}
      {shown && list.length === 0 && <ModelNameRow key={shown.id} saved={mine} err={p.err} onSave={choose} />}
    </>
  );
}

/** 伺服器沒有模型清單時的「模型」：輸入框，離開欄位就算選好；saved：現在的模型（換了提供者時是空的） */
function ModelNameRow(p: { saved: string; err: string; onSave: (model: string) => void }) {
  const [text, setText] = useState(p.saved);
  return (
    <div className="gr">
      <Lbl err={p.err || '這個伺服器沒有模型清單，照伺服器上的名稱輸入'}>模型</Lbl>
      <input
        type="text"
        placeholder="模型名稱"
        aria-label="模型"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() && text.trim() !== p.saved && p.onSave(text.trim())}
      />
    </div>
  );
}
