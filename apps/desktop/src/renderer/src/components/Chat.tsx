// 對話區（10 §6.1、§6.3、§6.4、§6.5）：對話頭、訊息區、輸入區、送不出時的提示行、新對話的打招呼
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ThreadMessage } from '@projecta/shared';
import { api, type AnswerNote, type AppState, type LiveRun } from '../state';
import { Bot } from './Bot';
import { IcAlert, IcChev, IcDown, IcPlus, IcSend, IcSidebar, IcStop } from './icons';
import { CopyButton, Markdown } from './Markdown';

const CATEGORY_TEXT: Record<string, string> = {
  llmNotConfigured: '未設定 LLM',
  apiKey: 'API Key 錯誤',
  rateLimit: '額度或頻率限制',
  network: '網路問題',
  modelConfig: '模型設定錯誤',
  providerDown: '提供者服務異常',
  internal: 'App 內部錯誤',
  unknown: '其他',
};
const WEEK = '日一二三四五六';
const fmtTime = (t: number) => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEK[d.getDay()]}）${p(d.getHours())}:${p(d.getMinutes())}`;
};
const greet = (h = new Date().getHours()) => (h >= 5 && h < 11 ? '早安' : h >= 11 && h < 18 ? '午安' : '晚安');

/**
 * 串流中：最後一行還沒寫完、而且只有 Markdown 符號時（例如清單「*   **雞排**」剛送到「*   **」），先不顯示這一行。
 * 不然那一瞬間會被當成分隔線（三個 *）或空的清單項目，畫面閃一條橫線。下一個字到了就照常顯示。
 */
export function holdPartialLine(text: string): string {
  const i = text.lastIndexOf('\n');
  const last = text.slice(i + 1);
  return last && /^[\s*\-_+=#>|`~]*$/.test(last) ? text.slice(0, i + 1) : text;
}

/** 思考過程：思考中閃動、即時顯示；想完收合成「已思考 N 秒 ›」 */
function Think({ text, live, sec }: { text: string; live: boolean; sec?: number }) {
  const [open, setOpen] = useState(live);
  useEffect(() => setOpen(live), [live]);
  return (
    <div className={'think' + (live ? ' live open' : open ? ' open' : '')}>
      <div className="th0" onClick={() => !live && setOpen(!open)}>
        <span>{live ? '思考中…' : sec ? `已思考 ${sec} 秒` : '已思考'}</span>
        {!live && <IcChev />}
      </div>
      <div className="tb">{text}</div>
    </div>
  );
}

/** 錯誤：一行小字，只有圖示是紅色；可以重試的是「重試」，不能的是「前往設定」；「詳細資訊」展開 */
function ErrorLine({
  e,
  onRetry,
  onSettings,
}: {
  e: NonNullable<AnswerNote['error']>;
  onRetry?: () => void;
  onSettings: () => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  // 展開詳細資訊後，捲到看得到
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [open]);
  return (
    <div ref={ref} className={'errl' + (open ? ' open' : '')}>
      <div className="r">
        <IcAlert />
        {e.message}。<span className="dot">·</span>
        {e.retryable && onRetry ? (
          <button className="lnk2" onClick={onRetry}>
            重試
          </button>
        ) : (
          <button className="lnk2" onClick={onSettings}>
            前往設定
          </button>
        )}
        <span className="dot">·</span>
        <span className="th0" onClick={() => setOpen(!open)}>
          詳細資訊
          <IcChev />
        </span>
      </div>
      <pre>
        {`分類：${CATEGORY_TEXT[e.category] ?? e.category}\n提供者：${e.provider || '—'} · ${e.model || '—'}\n時間：${fmtTime(e.at)}\n訊息：${e.detail ?? e.message}（API Key 已遮掉）`}
      </pre>
    </div>
  );
}

/** 一則回答＋下方的提示（步數上限、已停止、錯誤） */
function Answer(props: {
  text: string;
  reasoning?: string;
  thinkLive?: boolean;
  note?: AnswerNote;
  stopped?: boolean;
  error?: NonNullable<AnswerNote['error']>;
  toolSteps?: number;
  toolSec?: number;
  live?: boolean;
  maxSteps?: number;
  onContinue: () => void;
  onRetry?: () => void;
  onSettings: () => void;
}) {
  const n = props.note;
  const steps = props.toolSteps ?? n?.toolSteps;
  const sec = props.toolSec ?? n?.toolSec;
  return (
    <>
      {props.reasoning ? (
        <Think text={props.reasoning} live={!!props.thinkLive} {...(n?.thinkSec ? { sec: n.thinkSec } : {})} />
      ) : null}
      {steps ? (
        <div className="think">
          <div className="th0">
            <span>
              執行了 {steps} 個步驟{sec ? ` · ${sec.toFixed(1)} 秒` : ''}
            </span>
          </div>
        </div>
      ) : null}
      {props.text || n?.reason === 'stepLimit' || props.stopped ? (
        <div className="a">
          {props.text && <Markdown text={props.live ? holdPartialLine(props.text) : props.text} />}
          {n?.reason === 'stepLimit' && (
            <div className="endnote">
              已達步數上限{props.maxSteps ? `（${props.maxSteps} 步）` : ''}
              <span className="dot">·</span>
              <button className="lnk2" onClick={props.onContinue}>
                繼續
              </button>
            </div>
          )}
          {props.stopped && <div className="endnote">已停止</div>}
          {!props.live && props.text && (
            <div className="mact">
              <CopyButton text={props.text} />
            </div>
          )}
        </div>
      ) : null}
      {props.error && (
        <ErrorLine
          e={props.error}
          {...(props.onRetry ? { onRetry: props.onRetry } : {})}
          onSettings={props.onSettings}
        />
      )}
    </>
  );
}

export function Chat({ s, onToggleSide }: { s: AppState; onToggleSide: () => void }) {
  const [text, setText] = useState('');
  const [err, setErr] = useState('');
  const [atBottom, setAtBottom] = useState(true);
  const msgsRef = useRef<HTMLDivElement>(null);
  const inRef = useRef<HTMLTextAreaElement>(null);

  const busyRun = s.currentRuns.find((r) => r.started);
  const busy = s.currentRuns.length > 0;
  const has = !!text.trim();
  const blocked = s.status !== 'running' || !s.llmReady;
  const showStop = busy && !has && !!busyRun;

  // 新內容：停在最下面時自動往下捲；往上捲就不捲，右下角出現「↓」
  useLayoutEffect(() => {
    const el = msgsRef.current;
    if (el && atBottom) el.scrollTop = el.scrollHeight;
  });
  useEffect(() => {
    setAtBottom(true);
    inRef.current?.focus();
  }, [s.current]);
  const onScroll = () => {
    const el = msgsRef.current;
    if (el) setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
  };

  const grow = () => {
    const t = inRef.current;
    if (!t) return;
    t.style.height = 'auto';
    t.style.height = Math.min(t.scrollHeight, 174) + 'px';
  };
  useEffect(grow, [text]);

  const doSend = async (value: string) => {
    if (!value.trim() || blocked) return;
    setErr('');
    try {
      await s.send(value);
    } catch (e) {
      setErr((e as Error).message);
    }
  };
  const submit = () => {
    if (showStop && busyRun) return s.stop(busyRun.runId);
    if (!has) return;
    const v = text;
    setText('');
    void doSend(v);
  };
  const goSettings = () => s.setView({ page: 'settings', cat: s.providers.length ? 'model' : 'providers' });
  const goProviders = () => s.setView({ page: 'settings', cat: 'providers' });

  const lastUserText = (before: number) =>
    [...s.messages.slice(0, before)].reverse().find((m) => m.role === 'user')?.text ?? '';

  const renderStored = (m: ThreadMessage, i: number) => {
    if (m.role === 'user')
      return (
        <div key={m.id} className="u">
          {m.text}
        </div>
      );
    const note = s.notes[m.id];
    const error = m.error
      ? (note?.error ?? {
          category: m.error.category as never,
          message: m.error.message,
          retryable: !['apiKey', 'modelConfig', 'llmNotConfigured'].includes(m.error.category),
          at: new Date(m.createdAt).getTime(),
          provider: '',
          model: '',
        })
      : undefined;
    const isLast = i === s.messages.length - 1;
    return (
      <Answer
        key={m.id}
        text={m.text}
        {...(m.reasoning ? { reasoning: m.reasoning } : {})}
        {...(note ? { note } : {})}
        stopped={!!m.stopped}
        {...(error ? { error } : {})}
        maxSteps={s.settings?.maxSteps ?? 20}
        onContinue={() => void doSend('繼續')}
        {...(isLast && !busy ? { onRetry: () => void doSend(lastUserText(i)) } : {})}
        onSettings={goProviders}
      />
    );
  };

  const renderLive = (r: LiveRun) => (
    <div key={r.runId} style={{ display: 'contents' }}>
      {r.userText && (
        <div className={'u' + (r.queued ? ' q' : '')}>
          {r.queued && (
            <button className="qx2" aria-label="取消這則排隊的訊息" title="取消" onClick={() => s.stop(r.runId)}>
              ✕
            </button>
          )}
          {r.userText}
        </div>
      )}
      {r.started && !r.answer && !r.reasoning && !r.toolSteps && !r.error && !r.finished && (
        <div className="typing">
          <i />
          <i />
          <i />
        </div>
      )}
      {(r.started || r.finished) && (
        <Answer
          text={r.answer}
          reasoning={r.reasoning}
          thinkLive={!!r.thinkFrom && !r.thinkTo}
          toolSteps={r.toolSteps}
          {...(r.toolFrom ? { toolSec: ((r.toolTo ?? Date.now()) - r.toolFrom) / 1000 } : {})}
          live={!r.finished}
          stopped={r.finished === 'stopped'}
          {...(r.error ? { error: { ...r.error, provider: r.provider, model: r.model } } : {})}
          {...(r.finished === 'stepLimit' ? { note: { reason: 'stepLimit' } } : {})}
          maxSteps={s.settings?.maxSteps ?? 20}
          onContinue={() => void doSend('繼續')}
          onSettings={goProviders}
        />
      )}
    </div>
  );

  const empty = !s.messages.length && !s.runs.some((r) => r.threadId === s.current) && !s.tailNote;
  const nick = s.profile?.nickname?.trim();

  // 送不出時：輸入欄正上方一行小字（10 §6.5）
  let agst: React.ReactNode = null;
  if (s.status === 'restarting')
    agst = (
      <>
        <i className="sp2" />
        助理重新啟動中…
      </>
    );
  else if (s.status === 'failed')
    agst = (
      <>
        <IcAlert />
        助理無法啟動。<span className="dot">·</span>
        <button className="lnk2" onClick={() => void api.app.restartAgent()}>
          重新啟動
        </button>
      </>
    );
  else if (!s.llmReady)
    agst = (
      <>
        <IcAlert />
        還沒設定 LLM，設定好就能開始對話。<span className="dot">·</span>
        <button className="lnk2" onClick={goSettings}>
          前往設定
        </button>
      </>
    );
  else if (err)
    agst = (
      <>
        <IcAlert />
        {err}
      </>
    );
  const noLlm = s.status === 'running' && !s.llmReady;

  return (
    <section className="chat">
      <div className="chead">
        <button className="ibtn" aria-label="顯示或隱藏側欄" title="顯示或隱藏側欄" onClick={onToggleSide}>
          <IcSidebar />
        </button>
        <b>{s.threadTitle(s.current)}</b>
        <span className="sp" />
        <button className="ibtn newchat" aria-label="新對話" title="新對話" onClick={s.newChat}>
          <IcPlus />
        </button>
      </div>
      <div className="msgs" ref={msgsRef} onScroll={onScroll}>
        {empty ? (
          <div className="hello">
            <Bot />
            <div className="ht">
              <b>{nick ? `${greet()}，${nick}` : '你好'}</b>
              <small>我可以回答問題、幫你寫文章和整理重點。</small>
            </div>
          </div>
        ) : (
          <>
            {s.messages.map(renderStored)}
            {s.runs.filter((r) => r.threadId === s.current).map(renderLive)}
            {/* 出錯但紀錄裡沒有那則回答（例如 Agent 當掉）：錯誤接在最後 */}
            {s.tailNote?.error && !busy && (
              <>
                {s.tailNote.userText &&
                  !(s.messages.at(-1)?.role === 'user' && s.messages.at(-1)?.text === s.tailNote.userText) && (
                    <div className="u">{s.tailNote.userText}</div>
                  )}
                <ErrorLine
                  e={s.tailNote.error}
                  onRetry={() => void doSend(s.tailNote?.userText || lastUserText(s.messages.length))}
                  onSettings={goProviders}
                />
              </>
            )}
          </>
        )}
      </div>
      <button
        className={'tobot' + (atBottom ? '' : ' on')}
        aria-label="捲到最新訊息"
        title="捲到最新訊息"
        onClick={() => msgsRef.current?.scrollTo({ top: msgsRef.current.scrollHeight, behavior: 'smooth' })}
      >
        <IcDown />
      </button>
      <div className={'agst' + (agst ? ' on' : '')}>{agst}</div>
      <div className={'composer' + (noLlm ? ' off' : '')}>
        <textarea
          ref={inRef}
          rows={1}
          value={text}
          disabled={noLlm}
          placeholder={noLlm ? '設定好 LLM 才能輸入' : '輸入訊息…'}
          aria-label="輸入訊息"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            // Enter 送出、Shift+Enter 換行；輸入法選字時按 Enter 不送出
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              if (!blocked) submit();
            }
            if (e.key === 'Escape' && busyRun) s.stop(busyRun.runId);
          }}
        />
        <button
          className={'send' + (showStop ? ' stop' : '')}
          disabled={showStop ? false : blocked || !has}
          aria-label={showStop ? '停止回答' : busy ? '送出（排隊）' : '送出'}
          title={
            showStop
              ? '停止回答'
              : s.status === 'restarting'
                ? '助理重新啟動中，稍後就能送出'
                : noLlm
                  ? '還沒設定 LLM'
                  : busy
                    ? '送出（等目前的回答完成後處理）'
                    : '送出'
          }
          onClick={submit}
        >
          {showStop ? <IcStop /> : <IcSend />}
        </button>
      </div>
    </section>
  );
}
