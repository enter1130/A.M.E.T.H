// 畫面的資料：從 window.<介面名稱> 讀，跟著事件更新（docs/03、04、10 §6）
// 對話內容 ＝ 存好的訊息（threads.get）＋ 還在進行或排隊中的回答（事件即時組出來）
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  askedOf,
  getApi,
  ballPhraseCandidate,
  isCustomKind,
  type AgentStatus,
  type AppSettings,
  type ApprovalInput,
  type ApprovalLevel,
  type ApprovalLogin,
  type AskedWith,
  type AttachmentInfo,
  type CatalogProvider,
  type McpServerInfo,
  type ChatEvent,
  type ErrorCategory,
  type FinishReason,
  type Profile,
  type ProfileSummary,
  type ProviderInfo,
  type RemoteTaskStatus,
  type TaskCardInfo,
  type ThreadMessage,
  type ThreadSummary,
} from '@projecta/shared';
import { setMcpServers } from './components/toolText';
import { withSent } from './runs';

export const api = getApi();

/** 工具的一步（10 §2 的時間軸） */
export interface LiveStep {
  toolCallId: string;
  toolName: string;
  args: unknown;
  state: 'run' | 'ok' | 'bad' | 'wait' | 'stop';
  from: number;
  to?: number;
  result?: unknown;
  /**
   * 需要確認：卡片標題；回覆後記下決定。args：確認機制送來、要你確認的內容
   * （工具可能已經轉過格式，例如 createTask 的任務內容；不一定跟工具的原始參數一樣）
   */
  approval?: {
    reason: string;
    args?: unknown;
    /** 卡片的種類：危險的沒有「一律允許」 */
    level?: ApprovalLevel;
    /** 標題下面的說明（讀過外部內容後，UI-27） */
    note?: string;
    decided?: 'allow' | 'allowAlways' | 'deny';
    /** MCP 伺服器的登入過期，要重新驗證身分（UI-14）；同一步先確認、再要求驗證時，後來的蓋掉前面的 */
    login?: ApprovalLogin;
    /** MCP 伺服器要你填的資料（技術驗證 45） */
    input?: ApprovalInput;
  };
  /** MCP 遠端工作（Tasks，09 §15）：狀態和開始時間（毫秒） */
  remote?: { status: RemoteTaskStatus; since: number };
}

/** 回答裡照順序的內容：中間沒有文字、連續的工具合成一組（10 §2） */
export type LivePart =
  | { kind: 'text'; text: string }
  /** 一段思考（UI-21）：開始、想完的時間（後面接了文字、工具或整理就算想完） */
  | { kind: 'reasoning'; text: string; from: number; to?: number }
  | { kind: 'tools'; steps: LiveStep[] }
  /** 整理之前的對話（UI-16）：排在整理開始的位置；完成後記花了幾毫秒 */
  | { kind: 'organize'; from: number; ms?: number };

/** 一次回答（還在進行、排隊中，或剛結束還沒重新讀紀錄） */
export interface LiveRun {
  runId: string;
  threadId: string;
  userText: string;
  /** 打 / 指定的 Skill（回答一開始就顯示「使用了 Skill：名稱」，10 §8） */
  skill?: { id: string; name: string };
  /** 打 / 選的任務卡（回答一開始就顯示「執行任務：名稱」，09 §19 決定 ⑤） */
  taskCard?: TaskCardInfo;
  /** 這則提問的附件（顯示在提問氣泡上方） */
  attachments?: AttachmentInfo[];
  /** 送出的時間：用來把存好的訊息和進行中的回答分開 */
  sentAt: number;
  queued: boolean;
  started: boolean;
  /** 離開佇列、真的開始回答的時間：這之後存進去的訊息屬於這次回答 */
  startedAt?: number;
  answer: string;
  parts: LivePart[];
  toolSteps: number;
  error?: { category: ErrorCategory; message: string; retryable: boolean; detail?: string; at: number };
  provider: string;
  model: string;
  finished?: FinishReason;
  /** 收到的最後一個流水號：載入時補上的和即時收到的可能重複，舊的略過 */
  lastSeq?: number;
}

/** 回答出錯時，這個 App 開著時才有的細節（提供者、模型）。思考秒數、步驟秒數、步數上限記在紀錄裡（ThreadMessage.timing，2026-12-02） */
export interface AnswerNote {
  error?: LiveRun['error'] & { provider: string; model: string };
  /** 接在對話最後的錯誤：那則提問（紀錄裡沒存到時要顯示出來，重試也送它，連同 Skill、任務卡） */
  userText?: string;
  attachments?: AttachmentInfo[];
  asked?: AskedWith;
}

/** 設定頁的分類：model 是「助理設定」（2026-12-03 改名，內部名稱沿用）；懸浮球造型併進助理設定，沒有自己的頁 */
export type SettingsCat =
  'profile' | 'model' | 'folders' | 'mcp' | 'skills' | 'memory' | 'tasks' | 'providers' | 'general';

type View = { page: 'chat' } | { page: 'settings'; cat: SettingsCat; edit?: string | 'new' };

/**
 * 目前個人檔案的顏色（懸浮球用）：懸浮球只要這個，不用整套 useAppState——
 * 那會收每個字的事件、每次回答結束還向 Agent 重讀對話（2026-12-07）
 */
export function useProfileColor(): Profile['color'] | undefined {
  const [color, setColor] = useState<Profile['color']>();
  useEffect(() => {
    const load = () =>
      void api.profiles.getCurrent().then(
        (p) => setColor(p?.color),
        () => {},
      );
    load();
    return api.app.onConfigChanged(load);
  }, []);
  return color;
}

export function useAppState() {
  const [status, setStatus] = useState<AgentStatus>('restarting');
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [profiles, setProfiles] = useState<ProfileSummary[]>([]);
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
  /** MCP 伺服器（07 §7）：設定頁的清單；步驟時間軸用它顯示「GitHub · MCP」 */
  const [mcp, setMcp] = useState<McpServerInfo[]>([]);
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
  const loadMcp = useCallback(
    () =>
      api.mcp.list().then(
        (list) => {
          setMcp(list);
          setMcpServers(
            list.flatMap((m) => (m.status.prefix ? [{ id: m.id, prefix: m.status.prefix, name: m.name }] : [])),
          );
        },
        () => {},
      ),
    [],
  );
  const profileId = useRef<string | null>(null);
  /** 設定、個人檔案、提供者：開啟時讀一次，之後 Main 通知改了（onConfigChanged）才重讀 */
  const loadConfig = useCallback(async () => {
    const [s, p, pv, ps] = await Promise.all([
      api.app.getSettings(),
      api.profiles.getCurrent(),
      api.providers.list(),
      api.profiles.list(),
    ]);
    setSettings(s);
    setProfile(p);
    setProfiles(ps);
    setProviders(pv);
    // 換了個人檔案：MCP 清單跟著換（對話清單由 onCurrentChanged 換）
    if (profileId.current && profileId.current !== p.id) void loadMcp();
    profileId.current = p.id;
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
        void loadMcp();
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
    // 送出的提問（另一個視窗送的、任務執行開的）：馬上畫出提問氣泡，排隊中的也看得到；
    // 對話清單跟著重讀（任務在背景開的新對話一開始就出現在側欄）
    const offSent = api.chat.onSent((s) => {
      setRuns((rs) => withSent(rs, s, Date.now()));
      void loadThreads();
    });
    // 進行中的回答：這個畫面是後來才載入的（例如懸浮球重新建立）也接得上；先訂閱再補，重複的靠流水號略過
    void api.chat.live().then(
      (list) => {
        for (const r of list) {
          if (r.sent) {
            const sent = r.sent;
            setRuns((rs) => withSent(rs, sent, Date.now()));
          }
          for (const e of r.events) onEvent(e);
        }
      },
      () => {},
    );
    // 伺服器狀態改變（連線中 → 已連線／錯誤）：重讀清單（工具數量、前綴）
    const offMcp = api.mcp.onStatusChanged(() => void loadMcp());
    const offConfig = api.app.onConfigChanged(() => void loadConfig());
    // Main 要換頁：點提醒的通知回到對話、點「你有 N 個錯過的提醒」打開任務頁、系統匣的「設定」
    const offNav = api.app.onNavigate((to) =>
      setView(to.page === 'chat' ? { page: 'chat' } : { page: 'settings', cat: to.cat ?? 'model' }),
    );
    return () => {
      offConfig();
      offNav();
      offStatus();
      offCur();
      offEvent();
      offSent();
      offMcp();
    };
  }, []);

  const onEvent = (e: ChatEvent) => {
    const now = Date.now();
    setRuns((rs) => {
      let r = rs.find((x) => x.runId === e.runId);
      if (r && e.seq <= (r.lastSeq ?? 0)) return rs;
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
          parts: [],
          toolSteps: 0,
          provider: e.provider,
          model: e.model,
        };
        rs = [...rs, r];
      }
      const u: LiveRun = {
        ...r,
        lastSeq: e.seq,
        parts: r.parts.map((p) => (p.kind === 'tools' ? { ...p, steps: p.steps.map((x) => ({ ...x })) } : { ...p })),
      };
      const last = u.parts.at(-1);
      /** 接上新的一段：前面那段思考就算想完了 */
      const push = (p: LivePart) => {
        if (last?.kind === 'reasoning') last.to ??= now;
        u.parts.push(p);
      };
      const step = (id: string) =>
        u.parts.flatMap((p) => (p.kind === 'tools' ? p.steps : [])).find((x) => x.toolCallId === id);
      switch (e.type) {
        case 'state':
          if (e.state === 'queued') u.queued = true;
          if (e.state === 'thinking' || e.state === 'usingTool') {
            u.queued = false;
            u.started = true;
            u.startedAt ??= now;
          }
          break;
        case 'text':
          u.answer += e.text;
          if (last?.kind === 'text') last.text += e.text;
          else push({ kind: 'text', text: e.text });
          break;
        case 'reasoning':
          if (last?.kind === 'reasoning') last.text += e.text;
          else push({ kind: 'reasoning', text: e.text, from: now });
          break;
        case 'toolCall': {
          u.toolSteps += 1;
          const st: LiveStep = {
            toolCallId: e.toolCallId,
            toolName: e.toolName,
            args: e.args,
            state: 'run',
            from: now,
          };
          if (last?.kind === 'tools') last.steps.push(st);
          else push({ kind: 'tools', steps: [st] });
          break;
        }
        case 'toolResult': {
          const st = step(e.toolCallId);
          if (st) {
            const res = e.result as { stopped?: boolean } | null;
            st.result = e.result;
            st.to = now;
            st.state = res && typeof res === 'object' && res.stopped ? 'stop' : e.isError ? 'bad' : 'ok';
            if (st.approval?.decided === 'deny') st.state = 'bad';
          }
          break;
        }
        // 整理之前的對話（UI-16）：在整理開始的位置放一段「正在整理…」，完成後記花了多久；失敗就拿掉
        case 'organize': {
          const i = u.parts.findLastIndex((p) => p.kind === 'organize' && p.ms === undefined);
          const open = u.parts[i];
          if (e.phase === 'start') {
            if (!open) push({ kind: 'organize', from: now });
          } else if (open?.kind === 'organize') {
            if (e.phase === 'end') open.ms = now - open.from;
            else u.parts.splice(i, 1);
          }
          break;
        }
        case 'toolProgress': {
          // 遠端工作的狀態（只在改變時送）：開始時間用伺服器給的，沒有就用第一次收到的時間
          const st = step(e.toolCallId);
          if (st) {
            const since = e.since ? Date.parse(e.since) : NaN;
            st.remote = { status: e.status, since: st.remote?.since ?? (Number.isFinite(since) ? since : now) };
          }
          break;
        }
        case 'approvalRequired': {
          const st = step(e.toolCallId);
          if (st) {
            st.state = 'wait';
            st.approval = {
              reason: e.reason,
              args: e.args,
              level: e.level,
              ...(e.note ? { note: e.note } : {}),
              ...(e.login ? { login: e.login } : {}),
              ...(e.input ? { input: e.input } : {}),
            };
          }
          break;
        }
        case 'userResponded': {
          const st = step(e.toolCallId);
          if (st?.approval && e.decision) {
            st.approval.decided = e.decision;
            st.state = e.decision === 'deny' ? 'bad' : 'run';
          }
          break;
        }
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
          // 還在跑或等確認的步驟：標成已停止
          for (const p of u.parts)
            if (p.kind === 'tools')
              for (const x of p.steps) if (x.state === 'run' || x.state === 'wait') x.state = 'stop';
          if (last?.kind === 'reasoning') last.to ??= now;
          break;
      }
      return rs.map((x) => (x.runId === e.runId ? u : x));
    });
    if (e.type === 'finish') void afterFinish(e.threadId);
  };

  /** 回答結束：重新讀清單和紀錄，把提示接到那則回答上，再拿掉這個進行中的回答 */
  const afterFinish = async (threadId: string) => {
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
        // 時間、步數上限在紀錄裡（Agent 記的）；這裡只留出錯時的提供者和模型
        if (!r.error) continue;
        const note: AnswerNote = { error: { ...r.error, provider: r.provider, model: r.model } };
        if (mine) setNotes((n) => ({ ...n, [mine.id]: note }));
        else
          setTailNotes((n) => ({
            ...n,
            [threadId]: {
              ...note,
              userText: r.userText,
              ...(r.attachments ? { attachments: r.attachments } : {}),
              ...(askedOf(r) ? { asked: askedOf(r)! } : {}),
            },
          }));
      }
      return rs.filter((x) => !(x.threadId === threadId && x.finished));
    });
  };

  // ---- 動作 ----

  /** 每個對話最後一次送出的附件路徑：重試時一起再送（只記在這次開著的 App） */
  const lastPaths = useRef<Record<string, string[]>>({});
  /** newThread：不管現在開著哪個對話，開新對話送出（內容太長時「在新對話重問」） */
  const send = async (text: string, paths: string[] = [], skill?: string, task?: string, newThread = false) => {
    // 暗號（09 §22）：整句剛好是某個造型的暗號就切換懸浮球的角色，不送給助理、不建對話（Main 比對雜湊）
    const phrase = ballPhraseCandidate(text, { attachments: paths.length, skill, task });
    if (phrase && (await api.app.trySkinPhrase(phrase))) return;
    const threadId = newThread ? null : currentRef.current;
    const sentAt = Date.now();
    if (threadId)
      setTailNotes((n) => {
        const { [threadId]: _drop, ...rest } = n;
        return rest;
      });
    const r = await api.chat.send({
      text,
      ...(threadId ? { threadId } : {}),
      ...(paths.length ? { attachments: paths } : {}),
      ...(skill ? { skill } : {}),
      ...(task ? { task } : {}),
    });
    lastPaths.current[r.threadId] = paths;
    const att = r.attachments ?? [];
    if (!threadId)
      pendingTitles.current[r.threadId] = (text.trim() ? text : att.map((a) => a.name).join('、'))
        .replace(/\s+/g, ' ')
        .slice(0, 30);
    // 「開始」事件可能比回覆早到：補上提問文字（Main 也會用 chat.onSent 通知，收到幾次都一樣）
    setRuns((rs) => withSent(rs, { runId: r.runId, threadId: r.threadId, text, attachments: att }, sentAt));
    if (!threadId) {
      setCurrent(r.threadId);
      currentRef.current = r.threadId;
    }
  };

  const stop = (runId: string) => void api.chat.stop(runId);
  const newChat = () => void api.threads.setCurrent(null);
  const openThread = (id: string) => void api.threads.setCurrent(id);

  // ---- 算出來的狀態 ----

  const currentRuns = useMemo(() => runs.filter((r) => r.threadId === current && !r.finished), [runs, current]);
  const runningThreads = useMemo(() => new Set(runs.filter((r) => !r.finished).map((r) => r.threadId)), [runs]);
  /**
   * 已經開始、還在畫面上即時顯示的回答，它存進紀錄的那份先不顯示（避免重複）。
   * 用內容對：找到這個回答的提問（送出之後存的、文字一樣），從那裡開始藏起來；排隊中、還沒開始的不影響。
   * （不能用時間切：Mastra 回答的時間是回答結束時才記，會把剛結束的前一則也藏掉）
   */
  const shownMessages = useMemo(() => {
    const live = runs.filter((r) => r.threadId === current && r.started && (r.userText || r.attachments?.length));
    let cut = messages.length;
    for (const r of live) {
      for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]!;
        if (
          m.role === 'user' &&
          m.text === r.userText &&
          (m.attachments?.length ?? 0) === (r.attachments?.length ?? 0) &&
          new Date(m.createdAt).getTime() >= r.sentAt - 2000
        ) {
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
    profiles,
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
    lastPaths: (threadId: string | null) => (threadId ? (lastPaths.current[threadId] ?? []) : []),
    stop,
    newChat,
    openThread,
    mcp,
    refreshMcp: loadMcp,
    loadThreads,
  };
}

export type AppState = ReturnType<typeof useAppState>;
