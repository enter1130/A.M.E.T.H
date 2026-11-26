// 第 1 階段的測試畫面：確認「畫面 → preload → Main → Agent → 事件回到畫面」接通（不是正式畫面，正式畫面在第 2 階段）
import { useEffect, useRef, useState } from 'react';
import { getApi, type AgentStatus, type AppInfo, type ChatEvent } from '@projecta/shared';

const api = getApi();
const STATUS_TEXT: Record<AgentStatus, string> = { running: '運作中', restarting: '重新啟動中', failed: '無法啟動' };

const describe = (e: ChatEvent): string => {
  switch (e.type) {
    case 'start':
      return `開始（${e.provider} / ${e.model}）`;
    case 'state':
      return `狀態改變：${e.state}`;
    case 'text':
      return `文字片段：「${e.text}」`;
    case 'error':
      return `錯誤：${e.message}${e.retryable ? '（可以重試）' : ''}`;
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
  const [text, setText] = useState('你好');
  const [threadId, setThreadId] = useState<string | undefined>();
  const [runId, setRunId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    api.app
      .info()
      .then(setInfo)
      .catch(() => {});
    const offStatus = api.app.onAgentStatus(setStatus);
    const offEvent = api.chat.onEvent((e) => {
      setEvents((xs) => [...xs, e]);
      if (e.type === 'finish') setRunId((r) => (r === e.runId ? null : r));
    });
    return () => {
      offStatus();
      offEvent();
    };
  }, []);

  useEffect(() => {
    listRef.current?.lastElementChild?.scrollIntoView({ block: 'nearest' });
  }, [events]);

  const send = async () => {
    setError('');
    try {
      const r = await api.chat.send({ text, ...(threadId ? { threadId } : {}) });
      setThreadId(r.threadId);
      setRunId(r.runId);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <main>
      <header>
        <h1>{info?.name ?? ''} 骨架測試</h1>
        <span className={'badge ' + status}>Agent：{STATUS_TEXT[status]}</span>
      </header>
      <p className="note">第 1 階段：Agent 是假的，回答是寫死的，用來測試事件能不能從 Agent 經過 Main 送到畫面。</p>
      <div className="row">
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && send()}
          aria-label="訊息"
        />
        <button onClick={send} disabled={!text.trim()}>
          送出
        </button>
        <button onClick={() => runId && api.chat.stop(runId)} disabled={!runId}>
          停止
        </button>
        <button onClick={() => api.app.restartAgent()}>重新啟動 Agent</button>
        <button onClick={() => api.app.openLogsFolder()}>打開日誌資料夾</button>
      </div>
      {error && <p className="err">{error}</p>}
      <ol ref={listRef} className="events">
        {events.map((e) => (
          <li key={e.runId + ':' + e.seq} className={e.type}>
            <code>
              {e.runId.slice(-6)} #{e.seq}
            </code>{' '}
            {describe(e)}
          </li>
        ))}
      </ol>
      {info && (
        <footer>
          版本 {info.version} · {info.platform} · Electron {info.electron}
        </footer>
      )}
    </main>
  );
}
