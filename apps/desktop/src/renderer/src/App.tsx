// 測試畫面（第 1、2a 階段）：不是正式畫面，正式畫面在 2b 照 UI-04 做
// 用來手動試：設定 LLM → 送出、停止、排隊 → 對話清單、標題、重開後還在
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  getApi,
  type AgentStatus,
  type AppInfo,
  type ChatEvent,
  type ProviderInfo,
  type ThreadMessage,
  type ThreadSummary,
} from '@projecta/shared';

const api = getApi();
const STATUS_TEXT: Record<AgentStatus, string> = { running: '運作中', restarting: '重新啟動中', failed: '無法啟動' };
const KINDS = [
  ['openai-compatible', 'OpenAI 相容（自訂網址）'],
  ['ollama', 'Ollama'],
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['google', 'Google'],
  ['openrouter', 'OpenRouter'],
] as const;

const describe = (e: ChatEvent): string => {
  switch (e.type) {
    case 'start':
      return `開始（${e.provider} / ${e.model}）`;
    case 'state':
      return `狀態：${e.state}`;
    case 'text':
      return `文字：「${e.text}」`;
    case 'reasoning':
      return `思考：「${e.text}」`;
    case 'error':
      return `錯誤：${e.message}${e.retryable ? '（可以重試）' : ''}${e.detail ? ' · ' + e.detail : ''}`;
    case 'finish':
      return `結束（${e.reason}）`;
    default:
      return e.type;
  }
};

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [status, setStatus] = useState<AgentStatus>('restarting');
  const [events, setEvents] = useState<ChatEvent[]>([]);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [live, setLive] = useState<Record<string, string>>({});
  const [running, setRunning] = useState<string[]>([]);
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  // LLM 設定
  const [kind, setKind] = useState('openai-compatible');
  const [name, setName] = useState('公司伺服器');
  const [url, setUrl] = useState('');
  const [key, setKey] = useState('');
  const [testMsg, setTestMsg] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState('');
  const [modelNow, setModelNow] = useState('');
  const listRef = useRef<HTMLOListElement>(null);

  const guard = (p: Promise<unknown>) => p.catch((e: Error) => setError(e.message));
  // Agent 重新啟動中時清單讀不到，先略過，等下一次重新整理
  const refresh = useCallback(async () => {
    try {
      setProviders(await api.providers.list());
      const p = await api.profiles.getCurrent();
      setModelNow(p.model ? p.model.model : '（還沒選）');
      const cur = await api.threads.getCurrent();
      setCurrent(cur);
      setThreads(await api.threads.list());
      setMessages(cur ? await api.threads.get(cur).catch(() => []) : []);
    } catch {
      /* Agent 暫時不能用 */
    }
  }, []);

  useEffect(() => {
    api.app
      .info()
      .then(setInfo)
      .catch(() => {});
    const offStatus = api.app.onAgentStatus((s) => {
      setStatus(s);
      if (s === 'running') void refresh();
    });
    const offCur = api.threads.onCurrentChanged(() => void refresh());
    const offEvent = api.chat.onEvent((e) => {
      setEvents((xs) => [...xs.slice(-300), e]);
      if (e.type === 'start') setRunning((r) => [...r, e.runId]);
      if (e.type === 'text') setLive((l) => ({ ...l, [e.runId]: (l[e.runId] ?? '') + e.text }));
      if (e.type === 'finish') {
        setRunning((r) => r.filter((x) => x !== e.runId));
        setLive((l) => {
          const { [e.runId]: _done, ...rest } = l;
          return rest;
        });
        void refresh();
      }
    });
    void refresh();
    return () => {
      offStatus();
      offCur();
      offEvent();
    };
  }, [refresh]);

  useEffect(() => {
    listRef.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [events]);

  const saveAndTest = async () => {
    setError('');
    setTestMsg('測試中…');
    try {
      const existing = providers[0];
      const id = await api.providers.save({
        ...(existing ? { id: existing.id } : {}),
        kind,
        name,
        ...(url ? { url } : {}),
      });
      if (key) await api.providers.setApiKey(id, key);
      setKey('');
      const r = await api.providers.test(id);
      setTestMsg(r.ok ? `連線成功（${(r.ms / 1000).toFixed(1)} 秒）` : `失敗：${r.message}`);
      setModels(r.models ?? []);
      if (r.models?.[0]) setModel(r.models[0]);
      await refresh();
    } catch (e) {
      setTestMsg('');
      setError((e as Error).message);
    }
  };

  const useModel = () => {
    const p = providers[0];
    if (p && model)
      void guard(api.providers.setModel({ providerId: p.id, model, vision: false, reasoning: false }).then(refresh));
  };

  const send = async () => {
    setError('');
    try {
      await api.chat.send({ text, ...(current ? { threadId: current } : {}) });
      setText('');
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <main>
      <header>
        <h1>{info?.name ?? ''} 骨架測試</h1>
        <span className={'badge ' + status}>Agent：{STATUS_TEXT[status]}</span>
        <button onClick={() => api.app.restartAgent()}>重新啟動 Agent</button>
        <button onClick={() => api.app.openLogsFolder()}>打開日誌資料夾</button>
      </header>
      <p className="note">測試畫面（2a）：正式的主視窗在 2b。這裡用來試真的 LLM、停止、排隊、對話清單。</p>

      <section className="box llm">
        <b>LLM</b>
        <select value={kind} onChange={(e) => setKind(e.target.value)}>
          {KINDS.map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="名稱" style={{ width: 110 }} />
        <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="網址（自訂網址才要）" />
        <input
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={providers[0]?.hasKey ? 'API Key（已設定）' : 'API Key'}
          type="password"
        />
        <button onClick={saveAndTest}>儲存並測試連線</button>
        <span className="note">{testMsg}</span>
        <span className="sp" />
        {models.length ? (
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            {models.map((m) => (
              <option key={m}>{m}</option>
            ))}
          </select>
        ) : (
          <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="模型" style={{ width: 140 }} />
        )}
        <button onClick={useModel} disabled={!providers[0] || !model}>
          使用這個模型
        </button>
        <span className="note">目前：{modelNow}</span>
      </section>

      <div className="cols">
        <aside className="box col">
          <button onClick={() => guard(api.threads.setCurrent(null))}>＋ 新對話</button>
          {threads.map((t) => (
            <div
              key={t.id}
              className={'th' + (t.id === current ? ' cur' : '')}
              onClick={() => guard(api.threads.setCurrent(t.id))}
            >
              <div>{t.title || '（產生標題中）'}</div>
              <small>{t.preview}</small>
              <span
                className="x"
                onClick={(e) => {
                  e.stopPropagation();
                  void guard(api.threads.delete(t.id));
                }}
              >
                刪除
              </span>
            </div>
          ))}
        </aside>
        <section className="box col grow">
          <div className="msgs">
            {messages.map((m) => (
              <p key={m.id} className={m.role}>
                {m.text}
                {m.stopped ? '（已停止）' : ''}
                {m.error ? `⚠ ${m.error.message}` : ''}
              </p>
            ))}
            {Object.entries(live).map(([id, t]) => (
              <p key={id} className="assistant live">
                {t}
              </p>
            ))}
          </div>
          <div className="row">
            <input
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && !e.nativeEvent.isComposing && text.trim() && send()}
              placeholder="輸入訊息，Enter 送出（回答中送出會排隊）"
              aria-label="訊息"
            />
            <button onClick={send} disabled={!text.trim()}>
              送出
            </button>
            <button onClick={() => running.forEach((r) => api.chat.stop(r))} disabled={!running.length}>
              停止
            </button>
          </div>
          {error && <p className="err">{error}</p>}
        </section>
        <ol ref={listRef} className="events box col">
          {events.map((e) => (
            <li key={e.runId + ':' + e.seq} className={e.type}>
              <code>
                {e.runId.slice(-4)} #{e.seq}
              </code>{' '}
              {describe(e)}
            </li>
          ))}
        </ol>
      </div>
      {info && (
        <footer>
          版本 {info.version} · {info.platform} · Electron {info.electron}
        </footer>
      )}
    </main>
  );
}
