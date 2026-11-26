// 畫面的資料：從 window.<介面名稱> 讀，跟著事件更新（docs/03、04、10 §6）
// 對話內容 ＝ 存好的訊息（threads.get）＋ 還在進行或排隊中的回答（事件即時組出來）
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getApi,
  isCustomKind,
  type AgentStatus,
  type AppSettings,
  type CatalogProvider,
  type ChatEvent,
  type ErrorCategory,
  type FinishReason,
  type Profile,
  type ProviderInfo,
  type ThreadMessage,
  type ThreadSummary,
} from '@projecta/shared';

export const api = getApi();

/** 一次回答（還在進行、排隊中，或剛結束還沒重新讀紀錄） */
export interface LiveRun {
  runId: string;
  threadId: string;
  userText: string;
  /** 送出的時間：用來把存好的訊息和進行中的回答分開 */
  sentAt: number;
  queued: boolean;
  started: boolean;
  /** 離開佇列、真的開始回答的時間：這之後存進去的訊息屬於這次回答 */
  startedAt?: number;
  answer: string;
  reasoning: string;
  thinkFrom?: number;
  thinkTo?: number;
  toolSteps: number;
  toolFrom?: number;
  toolTo?: number;
  error?: { category: ErrorCategory; message: string; retryable: boolean; detail?: string; at: number };
  provider: string;
  model: string;
  finished?: FinishReason;
}

/** 回答結束後記下的提示（步數上限、思考幾秒、錯誤詳細資訊），重新讀紀錄後接在那則回答下面 */
export interface AnswerNote {
  reason?: FinishReason;
  thinkSec?: number;
  toolSteps?: number;
  toolSec?: number;
  error?: LiveRun['error'] & { provider: string; model: string };
  /** 接在對話最後的錯誤：那則提問（紀錄裡沒存到時要顯示出來，重試也送它） */
  userText?: string;
}

export type View = { page: 'chat' } | { page: 'settings'; cat: 'model' | 'providers'; edit?: string | 'new' };

export function useAppState() {
  const [status, setStatus] = useState<AgentStatus>('restarting');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [messages, setMessages] = useState<ThreadMessage[]>([]);
  const [runs, setRuns] = useState<LiveRun[]>([]);
  const [notes, setNotes] = useState<Record<string, AnswerNote>>({});
  /** 回答出錯但紀錄裡沒有那則回答（例如 Agent 當掉）：錯誤那一行接在對話最後面 */
  const [tailNotes, setTailNotes] = useState<Record<string, AnswerNote>>({});
  const [view, setView] = useState<View>({ page: 'chat' });
  /** 提供者和模型清單（Agent 從 Mastra 讀）：Agent 運作中才讀得到，讀到一次就留著 */
  const [catalog, setCatalog] = useState<CatalogProvider[]>([]);
  const catalogLoaded = useRef(false);
  const currentRef = useRef<string | null>(null);
  currentRef.current = current;
  /** 新對話送出時，第一則訊息先暫時當標題（10 §6.2） */
  const pendingTitles = useRef<Record<string, string>>({});

  const loadThreads = useCallback(() => api.threads.list().then(setThreads, () => {}), []);
  /** 讀不到（例如 Agent 重新啟動中）時回傳 null，畫面上的訊息不動 */
  const loadMessages = useCallback(async (id: string | null): Promise<ThreadMessage[] | null> => {
    const list = id ? await api.threads.get(id).catch(() => null) : [];
    if (list && currentRef.current === id) setMessages(list);
    return list;
  }, []);
  const loadConfig = useCallback(async () => {
    const [s, p, pv] = await Promise.all([api.app.getSettings(), api.profiles.getCurrent(), api.providers.list()]);
    setSettings(s);
    setProfile(p);
    setProviders(pv);
  }, []);

  useEffect(() => {
    void loadConfig();
    api.threads.getCurrent().then((id) => {
      setCurrent(id);
      currentRef.current = id;
      void loadMessages(id);
    });
    void loadThreads();
    const offStatus = api.app.onAgentStatus((s) => {
      setStatus(s);
      if (s === 'running') {
        if (!catalogLoaded.current)
          api.providers.catalog().then(
            (c) => {
              catalogLoaded.current = true;
              setCatalog(c);
            },
            () => {},
          );
        void loadThreads();
        const id = currentRef.current;
        void loadMessages(id).then((list) => list && id && settle(id, list));
      }
    });
    const offCur = api.threads.onCurrentChanged((id) => {
      setCurrent(id);
      currentRef.current = id;
      void loadMessages(id);
      void loadThreads();
    });
    const offEvent = api.chat.onEvent((e) => onEvent(e));
    return () => {
      offStatus();
      offCur();
      offEvent();
    };
  }, []);

  const onEvent = (e: ChatEvent) => {
    const now = Date.now();
    setRuns((rs) => {
      let r = rs.find((x) => x.runId === e.runId);
      if (!r) {
        if (e.type !== 'start') return rs;
        r = {
          runId: e.runId,
          threadId: e.threadId,
          userText: '',
          sentAt: now,
          queued: false,
          started: false,
          answer: '',
          reasoning: '',
          toolSteps: 0,
          provider: e.provider,
          model: e.model,
        };
        rs = [...rs, r];
      }
      const u: LiveRun = { ...r };
      switch (e.type) {
        case 'state':
          if (e.state === 'queued') u.queued = true;
          if (e.state === 'thinking' || e.state === 'usingTool') {
            u.queued = false;
            u.started = true;
            u.startedAt ??= now;
          }
          if (e.state === 'thinking' && u.toolFrom && !u.toolTo) u.toolTo = now;
          break;
        case 'text':
          if (u.thinkFrom && !u.thinkTo) u.thinkTo = now;
          u.answer += e.text;
          break;
        case 'reasoning':
          u.thinkFrom ??= now;
          u.reasoning += e.text;
          break;
        case 'toolCall':
          u.toolFrom ??= now;
          u.toolSteps += 1;
          break;
        case 'error':
          u.error = {
            category: e.category,
            message: e.message,
            retryable: e.retryable,
            ...(e.detail ? { detail: e.detail } : {}),
            at: now,
          };
          break;
        case 'finish':
          u.finished = e.reason;
          if (u.thinkFrom && !u.thinkTo) u.thinkTo = now;
          if (u.toolFrom && !u.toolTo) u.toolTo = now;
          break;
      }
      return rs.map((x) => (x.runId === e.runId ? u : x));
    });
    if (e.type === 'finish') void afterFinish(e.runId, e.threadId);
  };

  /** 回答結束：重新讀清單和紀錄，把提示接到那則回答上，再拿掉這個進行中的回答 */
  const afterFinish = async (_runId: string, threadId: string) => {
    void loadThreads();
    delete pendingTitles.current[threadId];
    if (threadId !== currentRef.current) {
      setRuns((rs) => rs.filter((x) => !(x.threadId === threadId && x.finished)));
      return;
    }
    const list = await loadMessages(threadId);
    // 讀不到（Agent 當掉、重新啟動中）：先留著這個回答，等 Agent 運作中再讀一次
    if (list) settle(threadId, list);
  };

  /** 已經結束的回答：在紀錄裡找到它的回答就把提示接上去；找不到（沒存到）就接在對話最後 */
  const settle = (threadId: string, list: ThreadMessage[]) => {
    setRuns((rs) => {
      for (const r of rs.filter((x) => x.threadId === threadId && x.finished)) {
        const from = (r.startedAt ?? r.sentAt) - 500;
        const mine = list.filter((m) => m.role === 'assistant' && new Date(m.createdAt).getTime() >= from).at(-1);
        const note: AnswerNote = { reason: r.finished };
        if (r.thinkFrom && r.thinkTo) note.thinkSec = Math.max(1, Math.round((r.thinkTo - r.thinkFrom) / 1000));
        if (r.toolSteps) {
          note.toolSteps = r.toolSteps;
          if (r.toolFrom && r.toolTo) note.toolSec = (r.toolTo - r.toolFrom) / 1000;
        }
        if (r.error) note.error = { ...r.error, provider: r.provider, model: r.model };
        if (mine) setNotes((n) => ({ ...n, [mine.id]: note }));
        else if (note.error) setTailNotes((n) => ({ ...n, [threadId]: { ...note, userText: r.userText } }));
      }
      return rs.filter((x) => !(x.threadId === threadId && x.finished));
    });
  };

  // ---- 動作 ----

  const send = async (text: string) => {
    const threadId = currentRef.current;
    const sentAt = Date.now();
    if (threadId)
      setTailNotes((n) => {
        const { [threadId]: _drop, ...rest } = n;
        return rest;
      });
    const r = await api.chat.send({ text, ...(threadId ? { threadId } : {}) });
    if (!threadId) pendingTitles.current[r.threadId] = text.replace(/\s+/g, ' ').slice(0, 30);
    // 「開始」事件可能比回覆早到：補上提問文字
    setRuns((rs) => {
      const has = rs.some((x) => x.runId === r.runId);
      const base: LiveRun = {
        runId: r.runId,
        threadId: r.threadId,
        userText: text,
        sentAt,
        queued: false,
        started: false,
        answer: '',
        reasoning: '',
        toolSteps: 0,
        provider: '',
        model: '',
      };
      return has ? rs.map((x) => (x.runId === r.runId ? { ...x, userText: text, sentAt } : x)) : [...rs, base];
    });
    if (!threadId) {
      setCurrent(r.threadId);
      currentRef.current = r.threadId;
    }
  };

  const stop = (runId: string) => void api.chat.stop(runId);
  const newChat = () => void api.threads.setCurrent(null);
  const openThread = (id: string) => void api.threads.setCurrent(id);

  const refreshConfig = loadConfig;

  // ---- 算出來的狀態 ----

  const currentRuns = useMemo(() => runs.filter((r) => r.threadId === current && !r.finished), [runs, current]);
  const runningThreads = useMemo(() => new Set(runs.filter((r) => !r.finished).map((r) => r.threadId)), [runs]);
  /**
   * 已經開始、還在畫面上即時顯示的回答，它存進紀錄的那份先不顯示（避免重複）。
   * 用內容對：找到這個回答的提問（送出之後存的、文字一樣），從那裡開始藏起來；排隊中、還沒開始的不影響。
   * （不能用時間切：Mastra 回答的時間是回答結束時才記，會把剛結束的前一則也藏掉）
   */
  const shownMessages = useMemo(() => {
    const live = runs.filter((r) => r.threadId === current && r.started && r.userText);
    let cut = messages.length;
    for (const r of live) {
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]!;
        if (m.role === 'user' && m.text === r.userText && new Date(m.createdAt).getTime() >= r.sentAt - 2000) {
          cut = Math.min(cut, i);
          break;
        }
      }
    }
    return cut === messages.length ? messages : messages.slice(0, cut);
  }, [messages, runs, current]);

  const llmReady = useMemo(() => {
    const m = profile?.model;
    const p = m && providers.find((x) => x.id === m.providerId);
    return !!p && (isCustomKind(p.kind) || p.hasKey);
  }, [profile, providers]);

  const threadTitle = (id: string | null) => {
    if (!id) return '新對話';
    return threads.find((t) => t.id === id)?.title || pendingTitles.current[id] || '新對話';
  };

  return {
    status,
    catalog,
    settings,
    profile,
    providers,
    threads,
    current,
    messages: shownMessages,
    runs,
    currentRuns,
    runningThreads,
    notes,
    tailNote: current ? tailNotes[current] : undefined,
    view,
    setView,
    llmReady,
    pendingTitles: pendingTitles.current,
    threadTitle,
    send,
    stop,
    newChat,
    openThread,
    refreshConfig,
    loadThreads,
    setSettings,
  };
}

export type AppState = ReturnType<typeof useAppState>;
