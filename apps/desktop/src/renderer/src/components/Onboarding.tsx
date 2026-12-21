// 第一次啟動的設定精靈（10 §6.5）：歡迎＋稱呼 → 連接 LLM（測試成功才能下一步；已經設定的提供者也能選，UI-35 ⑥）→ 選模型 → 授權資料夾（可以略過）→ 設定完成
// 「下一步」存不進去：原因在按鈕左邊，停在這一步
import { useEffect, useState } from 'react';
import { isCustomKind, NAME_MAX, OLLAMA_DEFAULT_URL, PRODUCT, type CatalogProvider } from '@projecta/shared';
import { api, type AppState } from '../state';
import { modelChoice, defaultProviderName, kindName, testText, useProviderTest } from '../providers';
import { useErr } from './useErr';
import { kindGroups, ProviderField } from './ProviderField';
import { Bot } from './Bot';
import { FolderList } from './Folders';
import { IcAlert, IcCheck, IcFolder, IcKey, IcSpark } from './icons';

/** 「建議」的模型：放在第一個並預設勾選 */
const RECOMMENDED: Record<string, string> = {
  openai: 'gpt-4.1',
  anthropic: 'claude-sonnet-4-5',
  google: 'gemini-2.5-pro',
  openrouter: 'openrouter/auto',
};

/** 設定精靈先列幾個模型（其他的按「顯示全部」） */
const MODELS_SHOWN = 8;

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

export function Onboarding({ s, onDone }: { s: AppState; onDone: () => void }) {
  const [step, setStep] = useState(0);
  const [nick, setNick] = useState(s.profile?.nickname ?? '');
  const catalog = s.catalog;
  // 提供者清單還沒讀到：打開設定精靈時再讀一次
  useEffect(s.loadCatalog, []);
  const kinds = kindGroups(catalog, 'new:');
  /** 選單上選的：已經設定的提供者有 ID（存好的新提供者也是；清單是之後才重讀的，種類記在這裡） */
  const first = s.providers[0];
  const [choice, setChoice] = useState<{ id?: string; kind: string }>(
    first ? { id: first.id, kind: first.kind } : { kind: 'anthropic' },
  );
  const existing = s.providers.find((p) => p.id === choice.id);
  const kind = choice.kind;
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const { test, run: runTest, reset: resetTest } = useProviderTest();
  const [model, setModel] = useState('');
  const [manual, setManual] = useState('');
  /** 模型清單展開全部（預設只列前 MODELS_SHOWN 個） */
  const [allModels, setAllModels] = useState(false);
  const { err, setErr, busy, run } = useErr();

  const custom = isCustomKind(kind);
  const name = existing?.name ?? kindName(kind, catalog);
  const found = test.st === 'ok' ? test.r : undefined;
  const models = modelsFor(kind, catalog, found?.models ?? existing?.models);
  const draft = () => ({
    // 存好的新提供者：清單是之後才重讀的，ID 用 choice 的、網址用畫面上填的
    ...(choice.id ? { id: choice.id, url: existing?.url ?? url } : { url }),
    kind,
    ...(key.trim() ? { key: key.trim() } : {}),
  });

  // 精靈裡的操作做不成：原因都在按鈕旁邊（UI-35）
  const finish = () => void run(api.app.finishOnboarding).then((ok) => ok && onDone());

  /** 換選單上的提供者：測試結果、選的模型都不算了 */
  const pick = (v: string) => {
    const p = s.providers.find((x) => x.id === v);
    setChoice(p ? { id: p.id, kind: p.kind } : { kind: v.slice('new:'.length) });
    setKey('');
    resetTest();
    setModel('');
    setErr('');
  };

  /** 每一步按「下一步」要存的：稱呼；提供者（Key 和測試查到的模型一起存，存好選單改選它）；模型 */
  const save = async () => {
    if (step === 0 && s.profile) await api.profiles.update({ id: s.profile.id, nickname: nick });
    if (step === 1) {
      const pid = await api.providers.save({
        ...draft(),
        name:
          existing?.name ??
          defaultProviderName(
            kind,
            catalog,
            s.providers.map((p) => p.name),
          ),
        ...(found?.models ? { models: found.models } : {}),
        ...(found?.modelContext ? { modelContext: found.modelContext } : {}),
      });
      setChoice({ id: pid, kind });
      setKey('');
    }
    if (step === 2 && choice.id) {
      const m = (models.length ? model || models[0] || '' : manual).trim();
      await api.providers.setModel(
        modelChoice(
          choice.id,
          m,
          catalog.find((c) => c.id === kind)?.models.find((x) => x.id === m),
        ),
      );
    }
  };
  const next = () => void run(save).then((ok) => ok && setStep(step + 1));

  if (step === 4)
    return (
      <div className="ob on">
        <div className="obs c done">
          <Bot happy />
          <h2>{nick.trim() ? `設定完成，${nick.trim()}` : '設定完成'}</h2>
          <p>可以開始對話了。這些設定之後都能在「設定」裡修改。</p>
          <button className="btn pri big" disabled={busy} onClick={finish}>
            開始使用
          </button>
          {err && <span className="ferr">{err}</span>}
        </div>
      </div>
    );

  const t = testText(test);
  const sub = t ? <small className={t.cls}>{t.text}</small> : <small>加密存在這台電腦</small>;
  const canNext =
    step === 0 ||
    step === 3 ||
    (step === 1 && test.st === 'ok') ||
    (step === 2 && (models.length ? true : !!manual.trim()));

  return (
    <div className="ob on">
      <div className="dots">
        {[0, 1, 2, 3].map((i) => (
          <i key={i} className={i === step ? 'on' : ''} />
        ))}
      </div>
      {step === 0 && (
        <div className="obs c">
          <Bot />
          <h2>歡迎使用 {PRODUCT.name}</h2>
          <p>你的桌面助理，可以回答問題、幫你寫文章和整理重點。先花一分鐘連接 AI 模型。</p>
          <div className="group">
            <div className="gr">
              <span className="lbl">
                怎麼稱呼你<small>可以不填，之後在設定頁改</small>
              </span>
              <input
                type="text"
                maxLength={NAME_MAX}
                placeholder="例如：小明"
                value={nick}
                onChange={(e) => setNick(e.target.value)}
              />
            </div>
          </div>
        </div>
      )}
      {step === 1 && (
        <div className="obs c">
          <div className="obi">
            <IcKey />
          </div>
          <h2>連接 LLM</h2>
          <p>用你自己的 API Key 連接 AI 模型，測試連線成功後就能繼續。</p>
          <div className="group">
            <div className="gr">
              <span className="lbl">提供者</span>
              <ProviderField
                value={choice.id ?? `new:${kind}`}
                groups={[
                  ...(s.providers.length
                    ? [{ label: '已經設定的', items: s.providers.map((p) => ({ value: p.id, label: p.name })) }]
                    : []),
                  { label: '常用', items: kinds.common },
                ]}
                all={[...s.providers.map((p) => ({ value: p.id, label: p.name })), ...kinds.all]}
                onChange={pick}
              />
            </div>
            {custom && !existing && (
              <div className="gr">
                <span className="lbl">網址</span>
                <input
                  type="text"
                  value={url}
                  placeholder={kind === 'ollama' ? OLLAMA_DEFAULT_URL : 'https://…/v1'}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    resetTest();
                  }}
                />
              </div>
            )}
          </div>
          <div className="group">
            <div className="gr">
              <span className="lbl">
                API Key
                {sub}
              </span>
              {kind === 'ollama' ? (
                <span className="val">不需要</span>
              ) : existing?.hasKey ? (
                <span className="val">已設定</span>
              ) : (
                <input
                  type="password"
                  placeholder={kind === 'openai-compatible' ? '貼上 API Key（沒有可以不填）' : '貼上 API Key'}
                  value={key}
                  onChange={(e) => {
                    setKey(e.target.value);
                    resetTest();
                  }}
                />
              )}
              <button
                className="btn sm"
                disabled={
                  test.st === 'run' ||
                  s.status !== 'running' ||
                  (!existing && kind === 'openai-compatible' && !url.trim())
                }
                onClick={() => void runTest(draft())}
              >
                測試連線
              </button>
            </div>
          </div>
        </div>
      )}
      {step === 2 && (
        <div className="obs c">
          <div className="obi">
            <IcSpark />
          </div>
          <h2>選模型</h2>
          <p>這個個人檔案對話時用的模型，之後可以在設定頁換。</p>
          <div className="group">
            {models.length ? (
              <>
                {(allModels ? models : models.slice(0, MODELS_SHOWN)).map((m) => (
                  <div
                    key={m}
                    className={'gr mrow' + ((model || models[0]) === m ? ' on' : '')}
                    onClick={() => setModel(m)}
                  >
                    <span className="lbl">
                      {modelLabel(kind, catalog, m)}
                      {m === RECOMMENDED[kind] && <span className="tag">建議</span>}
                      <small>{name}</small>
                    </span>
                    <IcCheck />
                  </div>
                ))}
                {/* 超過的收起來，按了列出全部（全面檢查 08F-15，原本只能選前 8 個） */}
                {!allModels && models.length > MODELS_SHOWN && (
                  <div className="gr">
                    <button className="lnk2" onClick={() => setAllModels(true)}>
                      顯示全部 {models.length} 個模型
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="gr">
                <span className="lbl">
                  模型名稱<small>伺服器沒有提供模型清單，請自己輸入</small>
                </span>
                <input type="text" value={manual} onChange={(e) => setManual(e.target.value)} />
              </div>
            )}
          </div>
        </div>
      )}
      {step === 3 && (
        <div className="obs c">
          <div className="obi">
            <IcFolder />
          </div>
          <h2>授權資料夾</h2>
          <p>
            助理可以讀寫你加入的資料夾（包含子資料夾）。
            <br />
            可以先略過，之後在設定頁加入。
          </p>
          <FolderList />
        </div>
      )}
      {/* 助理起不來（例如少了系統元件，2026-12-07 Sandbox 實測）：跟聊天畫面同一句（10 §6.5），多一個日誌資料夾 */}
      {s.status === 'failed' && (
        <div className="agst on">
          <IcAlert />
          助理無法啟動。<span className="dot">·</span>
          <button className="lnk2" onClick={() => void run(api.app.restartAgent)}>
            重新啟動
          </button>
          <span className="dot">·</span>
          <button className="lnk2" onClick={() => void run(api.app.openLogsFolder)}>
            打開日誌資料夾
          </button>
        </div>
      )}
      <div className="obf">
        <button className="btn txt" disabled={busy} onClick={finish}>
          稍後再設定
        </button>
        <span className="sp" />
        {step > 0 && (
          <button className="btn" onClick={() => setStep(step - 1)}>
            上一步
          </button>
        )}
        {err && <span className="ferr">{err}</span>}
        <button className="btn pri" disabled={!canNext || busy} onClick={next}>
          下一步
        </button>
      </div>
    </div>
  );
}
