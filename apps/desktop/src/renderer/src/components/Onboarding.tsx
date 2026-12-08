// 第一次啟動的設定精靈（10 §6.5）：歡迎＋稱呼 → 連接 LLM（測試成功才能下一步）→ 選模型 → 授權資料夾（可以略過）→ 設定完成
import { useState } from 'react';
import { COMMON_PROVIDERS, isCustomKind, OLLAMA_DEFAULT_URL, PRODUCT, type CatalogProvider } from '@projecta/shared';
import { api, type AppState } from '../state';
import { Bot } from './Bot';
import { FolderList } from './Folders';
import { IcAlert, IcCheck, IcFolder, IcKey, IcSpark } from './icons';

/** 精靈裡列出的提供者（06 §4 常用的 6 個） */
/** 「建議」的模型：放在第一個並預設勾選 */
export const RECOMMENDED: Record<string, string> = {
  openai: 'gpt-4.1',
  anthropic: 'claude-sonnet-4-5',
  google: 'gemini-2.5-pro',
  openrouter: 'openrouter/auto',
};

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
  const [kind, setKind] = useState('anthropic');
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [pid, setPid] = useState<string | null>(null);
  const [test, setTest] = useState<{ st: '' | 'run' | 'ok' | 'bad'; msg?: string; ms?: number; models?: string[] }>({
    st: '',
  });
  const [model, setModel] = useState('');
  const [manual, setManual] = useState('');

  const custom = isCustomKind(kind);
  const name = catalog.find((c) => c.id === kind)?.name ?? kind;
  const models = modelsFor(kind, catalog, test.models);

  const finish = async () => {
    await api.app.finishOnboarding();
    await s.refreshConfig();
    onDone();
  };

  const runTest = async () => {
    setTest({ st: 'run' });
    try {
      const id = await api.providers.save({
        ...(pid ? { id: pid } : {}),
        kind,
        name: kind === 'ollama' ? '本機 Ollama' : name,
        ...(custom ? { url: url.trim() || (kind === 'ollama' ? OLLAMA_DEFAULT_URL : '') } : {}),
      });
      setPid(id);
      if (key.trim()) await api.providers.setApiKey(id, key.trim());
      const r = await api.providers.test(id);
      setTest(
        r.ok
          ? { st: 'ok', ms: r.ms, ...(r.models ? { models: r.models } : {}) }
          : { st: 'bad', msg: r.message ?? '連線失敗' },
      );
    } catch (e) {
      setTest({ st: 'bad', msg: (e as Error).message });
    }
  };

  const next = async () => {
    if (step === 0) {
      if (s.profile) await api.profiles.update({ id: s.profile.id, nickname: nick });
    }
    if (step === 2) {
      const m = (models.length ? model || models[0] || '' : manual).trim();
      if (!pid || !m) return;
      const cap = catalog.find((c) => c.id === kind)?.models.find((x) => x.id === m);
      await api.providers.setModel({ providerId: pid, model: m, vision: cap?.vision === 'yes', reasoning: false });
    }
    setStep(step + 1);
  };

  if (step === 4)
    return (
      <div className="ob on">
        <div className="obs c done">
          <Bot happy />
          <h2>{nick.trim() ? `設定完成，${nick.trim()}` : '設定完成'}</h2>
          <p>可以開始對話了。這些設定之後都能在「設定」裡修改。</p>
          <button className="btn pri big" onClick={() => void finish()}>
            開始使用
          </button>
        </div>
      </div>
    );

  const sub =
    test.st === 'run' ? (
      <small>測試中…</small>
    ) : test.st === 'ok' ? (
      <small className="okt">連線成功（{((test.ms ?? 0) / 1000).toFixed(1)} 秒）</small>
    ) : test.st === 'bad' ? (
      <small className="err">{test.msg}</small>
    ) : (
      <small>加密存在這台電腦</small>
    );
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
                maxLength={20}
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
              <select
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value);
                  setTest({ st: '' });
                  setModel('');
                }}
              >
                {COMMON_PROVIDERS.map((k) => (
                  <option key={k} value={k}>
                    {catalog.find((c) => c.id === k)?.name ?? k}
                  </option>
                ))}
              </select>
            </div>
            {custom && (
              <div className="gr">
                <span className="lbl">網址</span>
                <input
                  type="text"
                  value={url}
                  placeholder={kind === 'ollama' ? OLLAMA_DEFAULT_URL : 'https://…/v1'}
                  onChange={(e) => {
                    setUrl(e.target.value);
                    setTest({ st: '' });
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
              ) : (
                <input
                  type="password"
                  placeholder={kind === 'openai-compatible' ? '貼上 API Key（沒有可以不填）' : '貼上 API Key'}
                  value={key}
                  onChange={(e) => {
                    setKey(e.target.value);
                    if (test.st) setTest({ st: '' });
                  }}
                />
              )}
              <button
                className="btn sm"
                disabled={
                  test.st === 'run' || s.status !== 'running' || (custom && kind === 'openai-compatible' && !url.trim())
                }
                onClick={() => void runTest()}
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
              models.slice(0, 8).map((m, i) => (
                <div
                  key={m}
                  className={'gr mrow' + ((model || models[0]) === m ? ' on' : '')}
                  onClick={() => setModel(m)}
                >
                  <span className="lbl">
                    {modelLabel(kind, catalog, m)}
                    {i === 0 && <span className="tag">建議</span>}
                    <small>{name}</small>
                  </span>
                  <IcCheck />
                </div>
              ))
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
            助理只能讀寫你加入的資料夾（包含子資料夾）。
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
          <button className="lnk2" onClick={() => void api.app.restartAgent()}>
            重新啟動
          </button>
          <span className="dot">·</span>
          <button className="lnk2" onClick={() => void api.app.openLogsFolder()}>
            打開日誌資料夾
          </button>
        </div>
      )}
      <div className="obf">
        <button className="btn txt" onClick={() => void finish()}>
          稍後再設定
        </button>
        <span className="sp" />
        {step > 0 && (
          <button className="btn" onClick={() => setStep(step - 1)}>
            上一步
          </button>
        )}
        <button className="btn pri" disabled={!canNext} onClick={() => void next()}>
          下一步
        </button>
      </div>
    </div>
  );
}
