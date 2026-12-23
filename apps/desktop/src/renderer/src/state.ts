// 畫面的資料：從 window.<介面名稱> 讀，跟著事件更新（docs/03、04、10 §6）
// 對話內容 ＝ 存好的訊息（threads.get）＋ 還在進行或排隊中的回答（事件即時組出來）
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getApi,
  ballPhraseCandidate,
  markUnreadable,
  type UnreadableFile,
  firstTitle,
  isCustomKind,
  type AgentStatus,
  type AppSettings,
  type ApprovalCard,
  type ApprovalDecision,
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
  type SendAttachment,
  type SettingsCat,
  type SkillSummary,
  type TaskCardInfo,
  type TaskInfo,
  type ThreadMessage,
  type ThreadSummary,
} from '@projecta/shared';
import { runChat } from './components/chatErr';
import { isEditing, leave } from './components/leave';
import { setMcpServers } from './components/toolText';
import { stepStateOf, waitingOf, withSent } from './runs';

/** 送出時帶的任務：任務 ID；任務的回答按「繼續」的加 continued（Main 不組任務的指令，提問就是「繼續」） */
export interface SendTask {
  id: string;
  continued?: boolean;
}

/** 提問上記的任務卡 → 重試時帶的任務（按「繼續」的那則還是「繼續」） */
export const sendTaskOf = (card: TaskCardInfo | undefined): SendTask | undefined =>
  card ? { id: card.id, ...(card.continued ? { continued: true } : {}) } : undefined;

export const api = getApi();

/** 助理（Agent）不是運作中時，設定頁各處要用到它的地方寫這一句（全面檢查 03-27：原本有的寫、有的只把按鈕灰掉，說法也不一樣） */
export const AGENT_DOWN = '助理沒在運作';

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
   * 需要確認：事件「需要確認」送來的卡片（shared 的 ApprovalCard），回覆後記下決定。args：確認機制送來、要你確認的內容
   * （工具可能已經轉過格式，例如 createTask 的任務內容；不一定跟工具的原始參數一樣）。
   * 同一步先確認、再要求登入時，後來的整張蓋掉前面的。存好的紀錄只有標題和決定
   */
  approval?: Pick<ApprovalCard, 'reason'> &
    Partial<Omit<ApprovalCard, 'toolName' | 'reason'>> & { decided?: ApprovalDecision };
  /** MCP 遠端工作（Tasks，09 §15）：狀態和開始時間（毫秒） */
  remote?: { status: RemoteTaskStatus; since: number };
  /** 做出來的檔案的實際位置（寫入、修改、複製、搬移做完時 Agent 帶來的，回答裡的檔案標籤，10 §6.3） */
  files?: string[];
  /** MCP 工具回傳的圖片（存好的紀錄才有，UI-20） */
  images?: AttachmentInfo[];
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
  /** 任務的執行（回答一開始就顯示「執行任務：名稱」，09 §19 決定 ⑤） */
  taskCard?: TaskCardInfo;
  /** 這則提問的附件（顯示在提問氣泡上方） */
  attachments?: AttachmentInfo[];
  /** 讀不到的附件（事件第 15 種） */
  unreadable?: UnreadableFile[];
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
  /** 回答開始前在等哪幾台 MCP 伺服器連線（名稱，全面檢查 08D-34） */
  mcpWait?: string[];
}

/** 回答出錯時，這個 App 開著時才有的細節（提供者、模型）。思考秒數、步驟秒數、步數上限記在紀錄裡（ThreadMessage.timing，2026-12-02） */
export interface AnswerNote {
  error?: LiveRun['error'] & { provider: string; model: string };
}

/** 還沒送出的附件：路徑、名稱、大小（附件清單顯示用；讀不到大小是 0） */
export interface Picked {
  path: string;
  name: string;
  size: number;
}

/**
 * 還沒送出的內容（10 §6.4）：打的字、附件、打 / 選的 Skill 或任務卡。
 * 每個個人檔案的每個對話各一份（新對話也一份）：進設定頁、換對話都還在，不會帶到別的對話；只記在這個視窗、這次開著的 App
 */
export interface Draft {
  text: string;
  files: Picked[];
  tag?: { kind: 'skill'; skill: SkillSummary } | { kind: 'task'; task: TaskInfo };
}
const EMPTY_DRAFT: Draft = { text: '', files: [] };

export type { SettingsCat };

/** edit：打開的那一筆（'new' 是新增）；from：從哪一頁來的，做完回那一頁（助理設定 → 新增提供者，08F-8） */
type View = { page: 'chat' } | { page: 'settings'; cat: SettingsCat; edit?: string | 'new'; from?: SettingsCat };
/** 設定頁的畫面（哪一類、編輯哪一筆、從哪一頁來） */
export type SettingsView = Extract<View, { page: 'settings' }>;

/**
 * 新增個人檔案（10 §3、UI-39）：改過沒存的先問，再打開設定頁的新增表單（還沒建立，按「新增」才存）；
 * 主視窗、小面板（經過 Main 叫主視窗做）同一條。from：按之前那一頁，按「取消」回去
 */
function newProfile(show: (v: View) => void, from: View) {
  leave(() =>
    show({ page: 'settings', cat: 'profile', edit: 'new', ...(from.page === 'settings' ? { from: from.cat } : {}) }),
  );
}

/** 這個個人檔案能不能用（選了模型、提供者有 Key 或是自架的）：主視窗、懸浮球同一個判斷 */
function llmReadyOf(profile: Profile | null | undefined, providers: ProviderInfo[]): boolean {
  const m = profile?.model;
  const p = m && providers.find((x) => x.id === m.providerId);
  return !!p && (isCustomKind(p.kind) || p.hasKey);
}

/**
 * 目前個人檔案的顏色、能不能用（懸浮球用：球的顏色、拖檔案收不收）：懸浮球只要這些，不用整套 useAppState——
 * 那會收每個字的事件、每次回答結束還向 Agent 重讀對話（2026-12-07）
 */
export function useBallProfile(): { color?: Profile['color']; llmReady: boolean } {
  const [v, setV] = useState<{ color?: Profile['color']; llmReady: boolean }>({ llmReady: false });
  useEffect(() => {
    // 讀不到的那一半當成沒有（顏色是預設、不收拖來的檔案），另一半照用
    const load = () =>
      void Promise.allSettled([api.profiles.getCurrent(), api.providers.list()]).then(([p, providers]) => {
        const profile = p.status === 'fulfilled' ? p.value : null;
        setV({
          color: profile?.color,
          llmReady: providers.status === 'fulfilled' && llmReadyOf(profile, providers.value),
        });
      });
    load();
    return api.app.onConfigChanged(load);
  }, []);
  return v;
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
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [view, setView] = useState<View>({ page: 'chat' });
  /** 現在的頁（Main 送來的事件是先註冊好的，要讀最新的） */
  const viewRef = useRef(view);
  viewRef.current = view;
  /** 第幾次換頁：設定頁的內容用它當 key，換到同一個分類也回到那一頁的清單（編輯到一半按「放棄」，UI-35） */
  const [visit, setVisit] = useState(0);
  /** 上次停在設定頁的哪個分類：從側欄、系統匣、懸浮球打開設定（沒指定分類）回到那裡，一開始是助理設定（全面檢查 03-58） */
  const lastCat = useRef<SettingsCat>('model');
  const show = (v: View) => {
    if (v.page === 'settings') lastCat.current = v.cat;
    setView(v);
    setVisit((n) => n + 1);
  };
  /** 換頁（設定頁裡的、Main 要換頁）只有這一條：表單改過沒存的先問 */
  const go = (v: View) => leave(() => show(v));
  /** 提供者和模型清單（Agent 從 Mastra 讀）：Agent 運作中才讀得到，讀到一次就留著 */
  const [catalog, setCatalog] = useState<CatalogProvider[]>([]);
  /** MCP 伺服器（07 §7）：設定頁的清單；步驟時間軸用它顯示「GitHub · MCP」 */
  const [mcp, setMcp] = useState<McpServerInfo[]>([]);
  const catalogLoaded = useRef(false);
  /**
   * 提供者清單（Mastra 的模型資料）：讀到一次就不再讀。讀不到（助理還沒好）不記，助理好了、打開設定精靈或設定頁都會再試
   * （全面檢查 08F-16：原本第一次失敗就要等下次助理重新啟動）
   */
  const loadCatalog = () => {
    if (catalogLoaded.current) return;
    api.providers.catalog().then(
      (c) => {
        catalogLoaded.current = true;
        setCatalog(c);
      },
      () => {},
    );
  };
  const currentRef = useRef<string | null>(null);
  currentRef.current = current;
  /** 新對話送出時，第一則訊息先暫時當標題（10 §6.2） */
  const pendingTitles = useRef<Record<string, string>>({});
  /** 正在開的新對話（第一則送出、還沒回來）：回來是對話 ID，送不出去是 null */
  const opening = useRef<Promise<string | null> | null>(null);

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
          // 工具名稱的前綴存在設定裡（UI-36）：伺服器關掉、沒連上時，舊對話的步驟也認得出來源
          setMcpServers(list.map((m) => ({ id: m.id, prefix: m.prefix, name: m.name })));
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
        loadCatalog();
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
            setRuns((rs) => withSent(rs, sent, r.sentAt ?? Date.now()));
          }
          for (const e of r.events) onEvent(e, e.at);
        }
      },
      () => {},
    );
    // 伺服器狀態改變（連線中 → 已連線／錯誤）：重讀清單（工具數量、前綴）
    const offMcp = api.mcp.onStatusChanged(() => void loadMcp());
    const offConfig = api.app.onConfigChanged(() => void loadConfig());
    // Main 要換頁、換個人檔案或對話（點通知、點跳動的球、系統匣的「設定」、小面板換個人檔案；UI-37 ⑤⑧）：
    // 全部一起經過「改過沒存的先問」，按「繼續編輯」就什麼都不換。只換個人檔案（沒給頁面）時主視窗可能藏著，要問就先叫出來
    const offNav = api.app.onNavigate((to) => {
      if (to.newProfile) return newProfile(show, viewRef.current);
      if (!to.page && isEditing()) void api.app.openMainWindow();
      leave(() => {
        void (async () => {
          // 換不了的原因寫在輸入膠囊上方（UI-38 ⑧），後面的不做
          const pid = to.profileId;
          if (
            pid &&
            pid !== profileId.current &&
            !(await runChat(() => api.profiles.setCurrent(pid), '換不了個人檔案'))
          )
            return;
          const tid = to.threadId;
          if (tid && !(await runChat(() => api.threads.setCurrent(tid), '打不開這段對話'))) return;
          if (!to.page) return;
          show(
            to.page === 'chat'
              ? { page: 'chat' }
              : { page: 'settings', cat: to.cat ?? lastCat.current, ...(to.taskId ? { edit: to.taskId } : {}) },
          );
        })();
      });
    });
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

  /** at：事件的時間（補上進行中的回答時是 Main 收到的時間，08B-31）；平常是現在 */
  const onEvent = (e: ChatEvent, at?: number) => {
    const now = at ?? Date.now();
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
            st.result = e.result;
            if (e.files) st.files = e.files;
            st.to = now;
            st.state = stepStateOf(e.result, e.isError, st.approval?.decided);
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
        // 等 MCP 伺服器連線：「思考中…」那一行改寫在等哪幾台，等完（空的）拿掉
        case 'mcpWait':
          if (e.servers.length) u.mcpWait = e.servers;
          else delete u.mcpWait;
          break;
        // 有附件讀不到：記下來，附件標上原因（附件那一行寫讀不到，點開寫原因）；提問比它晚到時 withSent 再標一次
        case 'unreadable':
          u.unreadable = e.files;
          if (u.attachments) u.attachments = markUnreadable(u.attachments, e.files);
          break;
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
            const { type: _type, toolCallId: _id, toolName: _name, ...card } = e;
            st.approval = card;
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

  /**
   * 已經結束的回答：拿掉進行中的，換成紀錄裡的（沒存進紀錄的 Agent 也記著，10 §6.3）。
   * 時間、步數上限、錯誤在紀錄裡（Agent 記的）；這裡只把出錯時的提供者和模型接到紀錄裡這個回答上（用回答 ID 對）
   */
  const settle = (threadId: string, list: ThreadMessage[]) => {
    setRuns((rs) => {
      for (const r of rs.filter((x) => x.threadId === threadId && x.finished && x.error)) {
        const mine = list.filter((m) => m.role === 'assistant' && m.runId === r.runId).at(-1);
        if (mine)
          setNotes((n) => ({ ...n, [mine.id]: { error: { ...r.error!, provider: r.provider, model: r.model } } }));
      }
      return rs.filter((x) => !(x.threadId === threadId && x.finished));
    });
  };

  // ---- 動作 ----

  /**
   * 送出。提問氣泡由 Main 的 chat.onSent 畫（每個視窗都收到，包含送出的這個），這裡不另外畫。
   * attachments：路徑和名稱（重試時是紀錄裡那則提問的附件）；task：任務 ID，任務的回答按「繼續」的加 continued；
   * newThread：不管現在開著哪個對話，開新對話送出（內容太長時「在新對話重問」）
   */
  const send = async (
    text: string,
    attachments: SendAttachment[] = [],
    skill?: string,
    task?: SendTask,
    newThread = false,
  ) => {
    // 暗號（09 §22）：整句剛好是某個造型的暗號就切換懸浮球的角色，不送給助理、不建對話（Main 比對雜湊）
    const phrase = ballPhraseCandidate(text, { attachments: attachments.length, skill, task: task?.id });
    if (phrase && (await api.app.trySkinPhrase(phrase))) return;
    let threadId = newThread ? null : currentRef.current;
    // 新對話的第一則還沒回來（還不知道對話 ID）又送一則：等它回來，送進同一個新對話，不另開一個（全面檢查 08B-29）
    if (!threadId && !newThread && opening.current) threadId = await opening.current;
    const req = api.chat.send({
      text,
      ...(threadId ? { threadId } : {}),
      ...(attachments.length ? { attachments } : {}),
      ...(skill ? { skill } : {}),
      ...(task ? { task: task.id, ...(task.continued ? { continued: true } : {}) } : {}),
    });
    const mine = threadId
      ? null
      : req.then(
          (x) => x.threadId,
          () => null,
        );
    if (mine) opening.current = mine;
    const r = await req.finally(() => {
      if (mine && opening.current === mine) opening.current = null;
    });
    const att = r.attachments ?? [];
    if (!threadId)
      pendingTitles.current[r.threadId] = firstTitle(
        text,
        att.map((a) => a.name),
      );
    if (!threadId) {
      setCurrent(r.threadId);
      currentRef.current = r.threadId;
    }
  };

  const stop = (runId: string) => void runChat(() => api.chat.stop(runId), '沒辦法停止');
  const newChat = () => void api.threads.setCurrent(null);
  // 打不開（不是這個個人檔案的、助理沒在運作查不了）：原因寫在輸入膠囊上方，跟 Main 要換對話時同一句
  const openThread = (id: string) => void runChat(() => api.threads.setCurrent(id), '打不開這段對話');

  // ---- 算出來的狀態 ----

  const currentRuns = useMemo(() => runs.filter((r) => r.threadId === current && !r.finished), [runs, current]);
  const runningThreads = useMemo(() => new Set(runs.filter((r) => !r.finished).map((r) => r.threadId)), [runs]);
  const waitingThreads = useMemo(() => waitingOf(runs), [runs]);
  /**
   * 已經開始、還在畫面上即時顯示的回答，它存進紀錄的那份先不顯示（避免重複）：
   * 用回答 ID 找到這個回答的提問（Agent 記在提問的 metadata），從那裡開始藏起來；排隊中、還沒開始的不影響
   */
  const shownMessages = useMemo(() => {
    let cut = messages.length;
    for (const r of runs)
      if (r.threadId === current && r.started) {
        const i = messages.findIndex((m) => m.role === 'user' && m.runId === r.runId);
        if (i >= 0) cut = Math.min(cut, i);
      }
    return cut === messages.length ? messages : messages.slice(0, cut);
  }, [messages, runs, current]);

  /** 現在這個對話的草稿（個人檔案＋對話；新對話是空字串） */
  const draftKey = (threadId: string | null) => `${profileId.current ?? ''}:${threadId ?? ''}`;
  const draft = drafts[draftKey(current)] ?? EMPTY_DRAFT;
  /** 改現在這個對話的草稿 */
  const setDraft = useCallback(
    (f: (d: Draft) => Draft) =>
      setDrafts((all) => {
        const k = draftKey(currentRef.current);
        return { ...all, [k]: f(all[k] ?? EMPTY_DRAFT) };
      }),
    [],
  );
  /** 送出：拿走現在的草稿（輸入欄清空）；送不出去時用 restore 放回（那個對話的草稿還是空的才放回，沒有蓋掉新打的） */
  const takeDraft = () => {
    const k = draftKey(currentRef.current);
    const d = drafts[k] ?? EMPTY_DRAFT;
    setDrafts((all) => ({ ...all, [k]: EMPTY_DRAFT }));
    const restore = () =>
      setDrafts((all) => {
        const now = all[k] ?? EMPTY_DRAFT;
        return now.text || now.files.length || now.tag ? all : { ...all, [k]: d };
      });
    return { draft: d, restore };
  };

  const llmReady = useMemo(() => llmReadyOf(profile, providers), [profile, providers]);

  const threadTitle = (id: string | null) => {
    if (!id) return '新對話';
    return threads.find((t) => t.id === id)?.title || pendingTitles.current[id] || '新對話';
  };

  return {
    status,
    catalog,
    loadCatalog,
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
    waitingThreads,
    notes,
    view,
    visit,
    /** 換頁：表單改過沒存的先問（UI-35） */
    setView: go,
    /** 打開設定（沒指定分類）：回到上次停的分類 */
    openSettings: () => go({ page: 'settings', cat: lastCat.current }),
    /** 新增個人檔案（個人檔案選單） */
    newProfile: () => newProfile(show, view),
    llmReady,
    pendingTitles: pendingTitles.current,
    threadTitle,
    send,
    draft,
    setDraft,
    takeDraft,
    stop,
    newChat,
    openThread,
    mcp,
    refreshMcp: loadMcp,
    loadThreads,
  };
}

export type AppState = ReturnType<typeof useAppState>;
