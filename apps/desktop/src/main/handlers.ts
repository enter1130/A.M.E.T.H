// 畫面送來的請求怎麼處理（docs/03 §3.3）：Main 自己處理的留下，要交給 Agent 的附上設定（含 Key）再轉過去
import type {
  AgentChatSendArgs,
  ApprovalLogin,
  ChatSendArgs,
  ChatSendResult,
  ChatSent,
  LiveRunEvents,
  ModelChoice,
  ProfileUpdate,
  ProviderDraft,
  ProviderInput,
  ThreadMessage,
  TaskInfo,
  Appearance,
  BallSkin,
  ProfileInput,
} from '@projecta/shared';
import {
  APPROVAL_DECISIONS,
  ballPhraseHash,
  isExecutable,
  localPath,
  MCP_LOGGING_IN,
  mcpMissingText,
  pad2,
  SKILL_DELETED,
  taskPrompt,
  treePath,
  webLink,
  ymd,
  type CardDraftChange,
  type ResolvePathArgs,
  type SkillMcpMissing,
  type Task,
  type TaskCardInfo,
  UserError,
} from '@projecta/shared';
import type { Logger } from '@projecta/shared/node';
import type { AgentHost } from './agent-host.js';
import type { ConfigStore } from './store/config.js';
import { pickableSkins, skinOfPhrase, skinsView, type SkinLoad } from './skins.js';
import {
  attachmentsRoot,
  checkAccess,
  checkFolderToAdd,
  isInside,
  pasteDir,
  THREAD_ID_RE,
} from '@projecta/shared/node';
import {
  attachmentUrl,
  type McpPermission,
  type McpServerInfo,
  type McpServerInput,
  type McpStatus,
} from '@projecta/shared';
import { authOf, type McpStore } from './store/mcp.js';
import type { SkillStore } from './store/skills.js';
import type { TaskStore } from './store/tasks.js';
import { deleteSkill, saveSkill, saveTask } from './actions.js';
import {
  discardCopies,
  type QueuedCopies,
  withAttachmentPaths,
  newThreadId,
  prepareAttachments,
  removeAttachments,
} from './attachments.js';

import fs from 'node:fs';
import path from 'node:path';

/** 任務開新對話執行（task-runner.ts → tasks.startRun）：哪個任務；新對話的固定標題、記著是哪個任務的哪一次 */
export interface StartTaskRun {
  task: Task;
  thread: NonNullable<AgentChatSendArgs['task']>;
}

/** 同一個任務上一次還沒結束（馬上執行一次、打 / 選都一樣） */
const TASK_BUSY = '這個任務正在執行或排隊中';
/** 檔案被搬走或刪掉了（點檔案標籤、圖片、檔案連結；UI-38 ⑧） */
const MISSING_FILE = '找不到這個檔案，可能已經搬走或刪掉了';

export interface HandlerDeps {
  /** 任務馬上執行一次（task-runner 的排隊）：busy 是這個任務上一次還沒結束，沒有排進去 */
  runTask: (t: Task) => 'busy' | 'queued' | 'started';
  /** 打 / 選的任務在目前的對話裡馬上開始（task-runner 的 runHere）：busy 是這個任務上一次還沒結束，沒有送出 */
  runTaskHere: <T extends { runId: string; threadId: string }>(t: Task, send: () => Promise<T>) => Promise<T | 'busy'>;
  host: AgentHost;
  cfg: ConfigStore;
  log: Logger;
  /** 送出了：通知所有視窗；記著這個回答屬於哪個個人檔案（接回暫停的回答時用，09 §21） */
  onChatSent: (sent: ChatSent, profileId: string) => void;
  /** 確認卡改了一欄：通知所有視窗（主視窗和小面板同一份） */
  onCardDraft: (change: CardDraftChange) => void;
  /** 暫停中、等這個確認的回答：哪個回答、對話、個人檔案、Main 手上最後的流水號（09 §21） */
  parkedRun: (
    toolCallId: string,
  ) => { runId: string; threadId: string; profileId: string; seq: number; login?: ApprovalLogin } | null;
  /** 進行中的回答（chat.live）：送出通知和到目前為止的事件 */
  liveRuns: () => LiveRunEvents[];
  /** 目前的對話改變時通知所有視窗（03 §7） */
  onCurrentThreadChanged: (threadId: string | null) => void;
  /** 設定精靈按了「開始使用」：這時才出現懸浮球和系統匣（UI-37 ⑨） */
  onOnboarded: () => void;
  /** 個人檔案選單換個人檔案：交給主視窗先問有沒有沒存的（UI-37 ⑧） */
  switchProfile: (profileId: string) => void;
  /** 套用外觀（Electron nativeTheme）；畫面重讀設定靠 ConfigStore 存檔時的通知 */
  applyAppearance: (a: Appearance) => void;
  /** 懸浮球的角色換了（09 §22）：換系統匣圖示並通知所有視窗 */
  applyBallSkin: (skin: BallSkin) => void;
  /** 讀到的造型包（09 §22） */
  skins: () => SkinLoad;
  /** 自己做的造型包放的資料夾（<userData>/skins） */
  skinsFolder: string;
  /** 重新讀造型包 */
  reloadSkins: () => void;
  /** 畫面檢查 style.css 不過（UI-38 ⑬）：有變才回 true */
  markSkinCssBad: (r: { pack: string; css: string; reason: string }) => boolean;
  /** App 資料夾（檔案工具一律不能碰，07 §3.3） */
  userData: string;
  /** 排隊中的訊息這次新複製的附件（排隊中就取消時刪掉） */
  queuedCopies: QueuedCopies;
  /** 打開系統的「選擇資料夾」視窗；取消回傳 null */
  pickFolder: () => Promise<string | null>;
  /** 打開系統的選檔視窗選 SKILL.md（Skill 匯入）；取消回傳 null */
  pickSkillFile: () => Promise<string | null>;
  /** 開發時：folders.add 可以直接給路徑（畫面測試用，CDP 操作不了系統視窗）；打包後是 false */
  allowFolderArg: boolean;
  /** 用系統預設程式開啟、在資料夾中顯示、移到資源回收筒（Electron shell） */
  openPath: (p: string) => Promise<string>;
  showInFolder: (p: string) => void;
  trashItem: (p: string) => Promise<void>;
  /** 系統的存檔視窗（預設檔名，放在這次開 App 上次存的資料夾，還沒存過是「下載」）；取消回 null */
  pickSavePath: (defaultName: string) => Promise<string | null>;
  /** 圖片檔放進剪貼簿（Electron 的 clipboard.write，轉成 PNG） */
  writeClipboardImage: (p: string) => Promise<void>;
  /** 剪貼簿裡的圖片（Electron clipboard.readImage）轉成 PNG；沒有圖片回傳 null */
  readClipboardImage: () => Promise<Buffer | null>;
  openExternal: (url: string) => Promise<void>;
  /** Skill（第二版，09 §17） */
  skills: SkillStore;
  /** MCP 伺服器設定（07 §7） */
  mcp: McpStore;
  /** Agent 最後回報的伺服器 × 個人檔案的狀態 */
  mcpStatus: (serverId: string, profileId: string) => McpStatus | undefined;
  /** 這個伺服器 × 個人檔案登入好了：接回等它登入的回答（UI-14） */
  resumeLogin: (toolCallId: string) => Promise<void>;
  /** 把所有個人檔案有啟用的伺服器送給 Agent（mcp.configure，03 §3.8） */
  configureMcp: () => Promise<void>;
  /** 任務（07 §5）：保存和計時都在 Main */
  tasks: TaskStore;
  /** 任務新增、取消、刪除後重算計時並通知畫面 */
  onTasksChanged: () => void;
  /** Skill 新增、修改、刪除、開關後通知畫面（全面檢查第二組 3） */
  onSkillsChanged: () => void;
  /** 開機自動啟動：寫進系統（dev 模式不寫，只存設定，09 §9） */
  applyLaunchAtLogin: (on: boolean) => void;
  /** 開機自動啟動現在開著嗎：讀系統實際的設定（使用者可能在系統裡關掉；dev 模式讀設定），UI-38 ⑩ */
  launchAtLogin: () => boolean;
}

type Handler = (args: unknown) => unknown;

const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new UserError(`缺少${what}`);
  return v;
};

/** 這個個人檔案給助理的授權資料夾、助理的資料夾和啟用的 MCP 伺服器（送出、App 重開後還原確認卡用同一份，UI-33、UI-34） */
export const placesFor = (cfg: ConfigStore, mcp: McpStore, profileId: string) => ({
  folders: cfg.folders(profileId),
  ownFolder: cfg.ownFolder(profileId),
  mcpServers: cfg.mcpEnabled(profileId).filter((id) => mcp.has(id)),
});

/** handlers：畫面叫得到的（RENDERER_FUNCTIONS）；startTaskRun：任務執行用，畫面叫不到 */
export function createHandlers(d: HandlerDeps): {
  handlers: Record<string, Handler>;
  startTaskRun: (o: StartTaskRun) => Promise<ChatSendResult>;
} {
  const { host, cfg, log, onCurrentThreadChanged } = d;
  /** 換了個人檔案（09 §22）：懸浮球、系統匣換成那個個人檔案的造型；跟原本一樣就不動（不播換造型的動畫） */
  const skinFollowsProfile = (before: string) => {
    if (cfg.ballSkin() !== before) d.applyBallSkin(cfg.ballSkin());
  };
  /** 檔案標籤要開的檔案：只接受目前個人檔案白名單內的路徑（03 §2.3） */
  const allowedFile = async (p: unknown): Promise<string> => {
    if (typeof p !== 'string') throw new UserError('找不到檔案');
    // 對話的附件（App 保存的複本）：要在 attachments/<對話ID>/ 裡，而且是目前個人檔案的對話（03 §2.3，2026-11-26）
    const attRoot = attachmentsRoot(d.userData);
    if (isInside(path.resolve(p), attRoot)) {
      const real = fs.existsSync(p) ? fs.realpathSync.native(p) : '';
      const rel = real ? path.relative(fs.realpathSync.native(attRoot), real).split(path.sep) : [];
      const tid = rel[0] ?? '';
      if (rel.length !== 2 || rel.includes('..') || !THREAD_ID_RE.test(tid)) throw new UserError('找不到檔案');
      const mine = (await host.request('threads.list', { resourceId: resourceId() })) as { id: string }[];
      if (!mine.some((t) => t.id === tid)) throw new UserError('找不到檔案');
      return real;
    }
    const r = checkAccess(p, cfg.fileRoots(), d.userData);
    if (!r.ok) throw new UserError(r.reason);
    if (!fs.existsSync(r.real)) throw new UserError(MISSING_FILE);
    return r.real;
  };
  const resourceId = () => cfg.currentProfile().id;

  /**
   * Skill 需要、現在用不了的 MCP 伺服器（07 §5.9 ⑤、UI-36 ①）：這個個人檔案沒開啟，或開了但需要登入、連不上
   * （連線中的算可以用：送出時會等它連好）。伺服器還在就用現在的名稱，不在了（別台電腦匯入、被刪掉）用 Skill 裡記的
   */
  const missingMcp = (
    needs: readonly { id: string; name: string }[] | undefined,
    profileId: string,
  ): SkillMcpMissing[] => {
    if (!needs?.length) return [];
    const on = new Set(cfg.mcpEnabled(profileId).filter((id) => d.mcp.has(id)));
    const names = new Map(d.mcp.list().map((s) => [s.id, s.name]));
    return needs.flatMap((n): SkillMcpMissing[] => {
      const name = names.get(n.id) ?? n.name;
      if (!on.has(n.id)) return [{ name, why: 'off' }];
      const st = d.mcpStatus(n.id, profileId)?.state;
      return st === 'needsLogin' ? [{ name, why: 'login' }] : st === 'error' ? [{ name, why: 'error' }] : [];
    });
  };

  /**
   * 送給 Agent 的一次回答（03 §4）：模型、步數上限、稱呼、助理的名字、角色設定、授權資料夾、MCP、Skill 都用這個個人檔案的。
   * 對話用目前的個人檔案；任務執行用任務所屬的個人檔案（09 §19）。打 / 指定或任務指定的 Skill 要是啟用的。
   * 需要的 MCP 伺服器這個個人檔案沒開啟的 Skill 不交給助理（Mastra 動態解析的 skills，07 §5.9 ⑤）；
   * 打 / 或任務指定了這種 Skill 就不送出（任務記失敗、通知寫缺哪些）
   */
  const agentArgs = (profileId: string, threadId: string, text: string, skillId?: string): AgentChatSendArgs => {
    const llm = cfg.llmForChat(profileId);
    const enabled = cfg.skillsEnabled(profileId);
    if (skillId && !d.skills.ids().includes(skillId)) throw new UserError(SKILL_DELETED);
    if (skillId && !enabled.includes(skillId)) throw new UserError('這個 Skill 沒有在這個個人檔案啟用');
    if (skillId) {
      const miss = missingMcp(d.skills.get(skillId).mcp, profileId);
      if (miss.length) throw new UserError(`這個 Skill 需要的 MCP 伺服器現在用不了：${mcpMissingText(miss)}`);
    }
    const usable = enabled.filter((id) => {
      try {
        return !missingMcp(d.skills.get(id).mcp, profileId).length;
      } catch {
        return false; // 讀不到的 Skill（壞掉、被刪掉）不交給助理
      }
    });
    const paths = d.skills.paths(usable);
    return {
      threadId,
      text,
      resourceId: profileId,
      llm,
      maxSteps: cfg.getSettings().maxSteps,
      nickname: cfg.nickname(profileId),
      persona: cfg.persona(profileId),
      assistantName: cfg.assistantName(profileId),
      // 整理長對話（觀察記憶，UI-16）：關掉時才帶
      ...(cfg.organizeOff(profileId) ? { organizeOff: true } : {}),
      // 授權資料夾、這個個人檔案啟用的 MCP 伺服器（07 §7.3）
      ...placesFor(cfg, d.mcp, profileId),
      // 這個個人檔案啟用的 Skill（07 §5.9）
      ...(paths.length ? { skills: paths } : {}),
      ...(skillId ? { skill: { id: skillId, name: d.skills.get(skillId).name } } : {}),
      appDataDir: d.userData,
    };
  };
  /** 暫停中、要重新登入的回答：登入哪個伺服器、哪個個人檔案（那個回答的） */
  /** OAuth 的對象：有啟用的、用瀏覽器登入的伺服器（設定頁、對話裡的登入卡同一個檢查，全面檢查 14） */
  const checkOAuth = (serverId: string, profileId: string) => {
    if (!d.mcp.isOAuth(serverId)) throw new UserError('這個伺服器不是用瀏覽器登入');
    return checkEnabled(serverId, profileId);
  };
  /** 作用在某個個人檔案那條連線的操作（重新連線、登入、登出）：那個個人檔案要有啟用（全面檢查 02-23） */
  const checkEnabled = (serverId: string, profileId: string) => {
    if (!cfg.mcpEnabled(profileId).includes(serverId)) throw new UserError('這個個人檔案沒有啟用這個伺服器');
    return { serverId, profileId };
  };
  /** 登入卡等的那個伺服器：回答所屬的個人檔案（登入卡記的優先） */
  const loginOf = (run: { profileId: string; login?: ApprovalLogin }) => ({
    serverId: String(run.login?.serverId ?? ''),
    profileId: run.login?.profileId ?? run.profileId,
  });
  /** 設定頁的登入、登出：目前的個人檔案 */
  const oauthTarget = (serverId: unknown) => checkOAuth(str(serverId, '伺服器'), resourceId());
  /**
   * 授權資料夾改了：告訴 Agent，進行中的回答移除了的就不能再讀寫（全面檢查 13）。
   * 助理沒在運作時沒有進行中的回答，不用送
   */
  const foldersChanged = () => {
    if (host.status !== 'running') return;
    host
      .request('folders.changed', { resourceId: resourceId(), folders: cfg.folders() })
      // 不記原因（可能帶路徑，08 §3）
      .catch(() => log.warn('通知助理授權資料夾改了失敗'));
  };
  const setCurrent = (id: string | null) => {
    if (cfg.currentThread === id) return;
    cfg.setCurrentThread(id);
    onCurrentThreadChanged(id);
  };

  /**
   * 執行任務送給 Agent 的內容（時間到、馬上執行一次、打 / 選的都是這一份，技術驗證 103、104）：任務所屬個人檔案的設定；
   * 提問（任務的指令，打 / 選時補充的話接在後面；按「繼續」的是「繼續」）、任務指定的 Skill、預先允許
   */
  const taskArgs = (task: Task, threadId: string, text: string): AgentChatSendArgs => ({
    ...agentArgs(task.profileId, threadId, text, task.action.kind === 'run' ? task.action.skill?.id : undefined),
    ...(task.allow?.length ? { allow: task.allow } : {}),
  });

  /**
   * 記在提問上的任務卡（每一次執行都記，三種入口同一份）：回答上方「執行任務：名稱 ›」；重試、繼續照它走任務的路
   * （預先允許、記一筆執行）。typed 是補充的話；continued 是按「繼續」送的（typed 就是「繼續」）
   */
  const taskCardOf = (task: Task, typed = '', continued = false): TaskCardInfo => ({
    id: task.id,
    name: task.name,
    prompt: taskPrompt(task),
    ...(typed.trim() ? { extra: typed.trim() } : {}),
    ...(continued ? { continued: true as const } : {}),
  });

  /**
   * 任務開新對話執行（task-runner 用；時間到、馬上執行一次；09 §19 決定 ②）：新對話先建好（固定標題、記著任務）。
   * 不開放給畫面，所以不放在 handler 表裡（全面檢查 33）
   */
  const startTaskRun = async (o: StartTaskRun): Promise<ChatSendResult> => {
    const taskCard = taskCardOf(o.task);
    const req: AgentChatSendArgs = { ...taskArgs(o.task, newThreadId(), taskPrompt(o.task)), task: o.thread, taskCard };
    const r = (await host.request('chat.send', req)) as ChatSendResult;
    d.onChatSent(
      { runId: r.runId, threadId: r.threadId, text: req.text, ...(req.skill ? { skill: req.skill } : {}), taskCard },
      req.resourceId,
    );
    return r;
  };

  /**
   * 確認卡改到一半的內容（確認 ID → 欄位 → 值）：主視窗和小面板開著同一張卡時兩邊同一份。
   * 只留還在等的確認（回覆了、回答停掉或結束就拿掉，每次讀寫時順便清；存不了再出現的卡內容就是改好的，留著也一樣）
   */
  const cardDrafts = new Map<string, Record<string, unknown>>();
  const dropEndedCards = () => {
    for (const id of cardDrafts.keys()) if (!d.parkedRun(id)) cardDrafts.delete(id);
  };

  /**
   * 回答裡的本機檔案連結 → 電腦上的位置：Windows 路徑照用；樹裡路徑（/下載/報價單.pdf）請 Agent 用目前對話的掛載樹換
   * （跟檔案工具同一棵，全面檢查），對不到就是找不到
   */
  const linkFile = async (href: unknown): Promise<string> => {
    const p = localPath(href);
    if (p) return p;
    const tree = treePath(href);
    if (!tree) throw new UserError('這個連結不能打開');
    const threadId = cfg.currentThread;
    const profileId = cfg.currentProfile().id;
    const req: ResolvePathArgs | null = threadId
      ? { ...placesFor(cfg, d.mcp, profileId), resourceId: profileId, threadId, path: tree }
      : null;
    const real = req ? ((await host.request('files.resolve', req)) as string | null) : null;
    if (!real) throw new UserError(MISSING_FILE);
    return real;
  };

  const handlers: Record<string, Handler> = {
    // ---- 對話 ----
    'chat.send': async (args) => {
      const a = args as ChatSendArgs;
      // 任務卡（09 §19 決定 ⑤）：打 / 選的任務、任務的回答按重試，在目前的對話裡跑；提問是任務的指令，補充的話（可以空白）接在後面。
      // 任務的回答按「繼續」：提問就是「繼續」，一樣走任務的路（預先允許、記一筆執行）
      const card = a?.task ? d.tasks.runnableOf(String(a.task), cfg.currentProfile().id) : undefined;
      if (card && card.action.kind !== 'run') throw new UserError('只提醒的任務不能在對話裡執行');
      const typed = typeof a?.text === 'string' ? a.text : '';
      const continued = !!card && a.continued === true;
      const text = card && !continued ? taskPrompt(card, typed) : typed;
      // 一定要輸入問題；只有附件不能送（10 §6.4，2026-11-26）
      if (!text.trim()) throw new UserError('請輸入問題');
      // 對話 ID：畫面送來的先檢查格式（之後拿來當附件資料夾名稱）；新對話由 Main 產生（附件要先複製到這個對話的資料夾）
      if (a.threadId && !THREAD_ID_RE.test(a.threadId)) throw new UserError('對話 ID 不正確');
      const threadId = a.threadId || newThreadId();
      // Main 附上目前個人檔案的設定；還沒設定 LLM 就在這裡擋下，不建立對話
      const base = card
        ? taskArgs(card, threadId, text)
        : agentArgs(cfg.currentProfile().id, threadId, text, a.skill || undefined);
      // 記著是哪個任務（提問和回答的 metadata）
      const taskCard = card ? taskCardOf(card, typed, continued) : undefined;
      /** 複製附件、送出 */
      const post = async () => {
        const { list: attachments, copied } = await prepareAttachments(
          a.attachments,
          threadId,
          d.userData,
          base.llm.vision,
        );
        const req: AgentChatSendArgs = {
          ...base,
          ...(attachments.length ? { attachments } : {}),
          ...(taskCard ? { taskCard } : {}),
        };
        try {
          const r = (await host.request('chat.send', req)) as ChatSendResult;
          d.queuedCopies.add(r.runId, r.threadId, copied);
          return { ...r, attachments };
        } catch (e) {
          // 送不出去（例如 Agent 沒有回應、對話不是這個個人檔案的）：這次新複製的檔案刪掉，資料夾空了也刪
          discardCopies(copied, d.userData, threadId);
          throw e;
        }
      };
      // 任務卡由任務執行那邊開始（同一個任務上一次還沒結束就不送）、記一筆執行、之後跟其他執行一樣通知
      const sent = card ? await d.runTaskHere(card, post) : await post();
      if (sent === 'busy') throw new UserError(TASK_BUSY);
      const { attachments, ...r } = sent;
      if (attachments.length) log.info('附件', { count: attachments.length }); // 不記檔名（08 §3）
      // 新對話的第一則：Main 把新的對話 ID 設成目前的對話（03 §7）
      if (!a.threadId) setCurrent(r.threadId);
      const shown = attachments.map((x) => ({
        name: x.name,
        kind: x.kind,
        file: x.file,
        path: x.path,
        ...(x.kind === 'image' ? { url: attachmentUrl(threadId, x.file) } : {}),
      }));
      // 每個視窗都畫出這則提問（主視窗和懸浮球小面板，2026-11-30）
      d.onChatSent(
        {
          runId: r.runId,
          threadId: r.threadId,
          text,
          ...(shown.length ? { attachments: shown } : {}),
          ...(base.skill ? { skill: base.skill } : {}),
          ...(taskCard ? { taskCard } : {}),
        },
        base.resourceId,
      );
      return { ...r, ...(shown.length ? { attachments: shown } : {}) };
    },
    'chat.live': () => d.liveRuns(),
    'chat.stop': async (args) => {
      const r = (await host.request('chat.stop', args)) as { dropped: boolean };
      if (r.dropped) d.queuedCopies.discard(String((args as { runId?: string })?.runId ?? ''));
    },
    // 回覆確認（09 §21）：接回暫停中的回答。設定用那個對話所屬個人檔案的（不是目前選的）；任務的那次帶任務的預先允許
    'chat.respondApproval': (args) => {
      const a = args as { toolCallId?: string; decision?: string; content?: unknown };
      if (!(APPROVAL_DECISIONS as readonly string[]).includes(String(a?.decision))) throw new UserError('決定不正確');
      const run = d.parkedRun(String(a?.toolCallId ?? ''));
      if (!run) throw new UserError('這個確認已經結束了');
      // 「需要登入」按了取消：瀏覽器那邊的登入也停掉（不等 5 分鐘逾時）
      if (run.login && a.decision === 'deny') void host.request('mcp.cancelLogin', loginOf(run)).catch(() => {});
      const task = d.tasks
        .listAll()
        .find((t) => t.runs?.some((x) => x.threadId === run.threadId && x.status === 'waiting'));
      return host.request('chat.respondApproval', {
        runId: run.runId,
        toolCallId: a.toolCallId,
        decision: a.decision,
        ...(a.content !== undefined ? { content: a.content } : {}),
        args: {
          ...agentArgs(run.profileId, run.threadId, ''),
          ...(task?.allow?.length ? { allow: task.allow } : {}),
        },
        seq: run.seq,
      });
    },

    'chat.cardDraft': (id) => {
      dropEndedCards();
      return cardDrafts.get(str(id, '確認')) ?? {};
    },
    'chat.setCardDraft': (args) => {
      const c = args as CardDraftChange;
      const id = str(c?.toolCallId, '確認');
      dropEndedCards();
      if (!d.parkedRun(id)) return;
      const field = str(c.field, '欄位');
      cardDrafts.set(id, { ...cardDrafts.get(id), [field]: c.value });
      d.onCardDraft({ toolCallId: id, field, value: c.value, from: String(c.from ?? '') });
    },

    // 「需要登入」的卡（UI-14）：登入那個回答的個人檔案（不是目前選的）；登入完成由 index.ts 接回那個回答。
    // 已經登入好了（在設定頁先登入了，或卡片看到登入完成）就接回那一步；接不回丟原因給卡片（UI-31）
    'chat.verifyLogin': async (args) => {
      const a = args as { toolCallId?: string; reopen?: boolean };
      const run = d.parkedRun(String(a?.toolCallId ?? ''));
      if (!run?.login) throw new UserError('這個確認已經結束了');
      const l = loginOf(run);
      const t = checkOAuth(l.serverId, l.profileId);
      const s = d.mcpStatus(t.serverId, t.profileId);
      if (s?.state === 'connected' && !s.loggingIn) return d.resumeLogin(String(a.toolCallId));
      if (a.reopen) await host.request('mcp.cancelLogin', t).catch(() => {});
      await host.request('mcp.login', t);
    },

    // ---- 授權資料夾（07 §7.5） ----
    'folders.list': () => cfg.folders(),
    // 助理的資料夾（UI-34）：還沒存過東西時先建好，打開才看得到
    'folders.own': () => cfg.ownFolder(),
    'folders.openOwn': async () => {
      const dir = cfg.ownFolder();
      fs.mkdirSync(dir, { recursive: true });
      const err = await d.openPath(dir);
      if (err) throw new UserError('打不開助理的資料夾');
    },
    'folders.add': async (arg) => {
      const picked = d.allowFolderArg && typeof arg === 'string' ? arg : await d.pickFolder();
      if (!picked) return { added: null };
      const r = checkFolderToAdd(picked, cfg.folders(), d.userData);
      if (!r.ok) return { added: null, reason: r.reason };
      cfg.addFolder(r.real);
      foldersChanged();
      log.info('加入授權資料夾'); // 不記路徑（08 §3）
      return { added: r.real };
    },
    // 新增個人檔案的表單（UI-39）：選、檢查，不存（按「建立」時跟個人檔案一起存，profiles.create 再檢查一次）
    'folders.pick': async (arg) => {
      const o = (arg ?? {}) as { taken?: unknown; path?: unknown };
      const taken = Array.isArray(o.taken) ? o.taken.filter((x): x is string => typeof x === 'string') : [];
      const picked = d.allowFolderArg && typeof o.path === 'string' ? o.path : await d.pickFolder();
      if (!picked) return { picked: null };
      const r = checkFolderToAdd(picked, taken, d.userData);
      return r.ok ? { picked: r.real } : { picked: null, reason: r.reason };
    },
    'folders.remove': (p) => {
      cfg.removeFolder(String(p ?? ''));
      foldersChanged();
      log.info('移除授權資料夾');
    },
    'app.openPath': async (p) => {
      const err = await d.openPath(await allowedFile(p));
      if (err) throw new UserError('沒有程式可以開啟這個檔案');
    },
    'app.showInFolder': async (p) => d.showInFolder(await allowedFile(p)),
    // 工具產生的圖片的右鍵（UI-20）：另存到使用者在存檔視窗選的地方、複製圖片
    'app.saveCopyAs': async (p) => {
      const real = await allowedFile(p);
      // 預設檔名帶時間（跟貼上的圖片同一種寫法），存第二張不會撞名（全面檢查 08E-15）
      const n = new Date();
      const name = `圖片 ${ymd(n)} ${pad2(n.getHours())}-${pad2(n.getMinutes())}-${pad2(n.getSeconds())}${path.extname(real)}`;
      const dest = await d.pickSavePath(name);
      if (!dest) return null;
      fs.copyFileSync(real, dest);
      return path.basename(dest);
    },
    'app.copyImage': async (p) => d.writeClipboardImage(await allowedFile(p)),
    // 貼上圖片（Ctrl+V，2026-12-08）：截圖這類沒有檔案的，讀剪貼簿存成 PNG，當一般附件用（送出時照常檢查、複製）
    'app.pasteImage': async () => {
      const png = await d.readClipboardImage();
      if (!png?.length) throw new UserError('剪貼簿裡沒有圖片');
      const dir = pasteDir(d.userData);
      fs.mkdirSync(dir, { recursive: true });
      const n = new Date();
      const base = `貼上的圖片 ${ymd(n)} ${pad2(n.getHours())}-${pad2(n.getMinutes())}-${pad2(n.getSeconds())}`;
      let name = `${base}.png`;
      for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = `${base} (${i}).png`;
      const file = path.join(dir, name);
      fs.writeFileSync(file, png);
      return { path: file, name, size: png.length };
    },
    // 回答裡的本機檔案連結（08 §1，2026-11-30）：授權資料夾或附件裡、不是執行檔 → 用預設程式開；其他的 → 在資料夾中顯示（不執行）；不記路徑。
    // 右鍵「在資料夾中顯示」（UI-38 ⑨）：直接在資料夾中顯示，規則一樣（只收磁碟機開頭的本機路徑）
    'app.openLocalLink': async (args) => {
      const { href, reveal } = (args ?? {}) as { href?: unknown; reveal?: unknown };
      const p = await linkFile(href);
      if (!fs.existsSync(p)) throw new UserError(MISSING_FILE);
      if (reveal !== true && !isExecutable(p)) {
        const inside = await allowedFile(p).catch(() => null);
        if (inside) {
          const err = await d.openPath(inside);
          if (err) throw new UserError('沒有程式可以開啟這個檔案');
          return { action: 'opened' as const };
        }
      }
      d.showInFolder(path.resolve(p));
      return { action: 'shown' as const };
    },
    // 回答裡的連結：只開 http/https，不記網址（08 §1、§3）
    'app.openExternal': async (url) => {
      const href = webLink(url);
      if (!href) throw new UserError('這個連結不能打開');
      await d.openExternal(href);
    },

    // ---- 對話紀錄 ----
    'threads.list': () => host.request('threads.list', { resourceId: resourceId() }),
    'threads.get': async (threadId) => {
      const id = str(threadId, '對話');
      const msgs = (await host.request('threads.get', { resourceId: resourceId(), threadId: id })) as ThreadMessage[];
      return withAttachmentPaths(msgs, d.userData, id);
    },
    'threads.delete': async (threadId) => {
      const id = str(threadId, '對話');
      await host.request('threads.delete', { resourceId: resourceId(), threadId: id });
      // 附件一起刪（07 §4.7）
      removeAttachments(d.userData, id);
      // 任務「最近執行」裡用這段對話的，改寫「對話已刪除」（UI-43）
      if (d.tasks.dropThread(id)) d.onTasksChanged();
      // 刪掉的是目前的對話：變成新對話（03 §7）
      if (cfg.currentThread === id) setCurrent(null);
      log.info('刪除對話');
    },
    'threads.rename': (args) => {
      const a = args as { threadId?: string; title?: string };
      return host.request('threads.rename', {
        resourceId: resourceId(),
        threadId: str(a?.threadId, '對話'),
        title: String(a?.title ?? ''),
      });
    },
    // MCP 伺服器（07 §7.5）：設定和機密 Main 保管；改了就 mcp.configure 通知 Agent
    'mcp.list': (): McpServerInfo[] => {
      const enabled = new Set(cfg.mcpEnabled());
      const pid = resourceId();
      return d.mcp.list().map((s) => {
        // 目前個人檔案那條連線的狀態（每個個人檔案一條，UI-36）；沒啟用、助理沒在運作時沒有
        const status = enabled.has(s.id) ? d.mcpStatus(s.id, pid) : undefined;
        return {
          id: s.id,
          name: s.name,
          prefix: s.prefix,
          type: s.type,
          auth: authOf(s),
          ...(s.oauthClientId ? { oauthClientId: s.oauthClientId } : {}),
          ...(s.oauthClientSecret ? { oauthClientSecretSet: true } : {}),
          ...(s.command ? { command: s.command, args: s.args ?? [] } : {}),
          ...(s.url ? { url: s.url } : {}),
          secretNames: s.secretNames,
          enabled: enabled.has(s.id),
          ...(status ? { status } : {}),
        };
      });
    },
    'mcp.save': async (input) => {
      const a = input as McpServerInput;
      const isNew = !a?.id;
      // 等瀏覽器登入時不存：改名、改網址會重建連線，新連線不知道在登入，瀏覽器那邊登入成功也接不上（全面檢查 08D-4，跟「重新連線」同一條）
      if (a?.id && cfg.mcpProfilesFor(a.id).some((pid) => d.mcpStatus(String(a.id), pid)?.loggingIn))
        throw new UserError(MCP_LOGGING_IN);
      const id = await d.mcp.save(a);
      // 新增後自動在目前的個人檔案啟用（07 §7.2）
      if (isNew) cfg.setMcpEnabled(id, true);
      log.info(isNew ? '新增 MCP 伺服器' : '修改 MCP 伺服器', { type: a.type }); // 不記名稱、指令和機密（08 §3）
      await d.configureMcp();
      return id;
    },
    // 貼上 JSON 一次新增好幾個（UI-36 ④）：一次存好，有一個不行就都不新增
    'mcp.addMany': async (inputs) => {
      if (!Array.isArray(inputs)) throw new UserError('格式不正確');
      const ids = await d.mcp.addMany(inputs as McpServerInput[]);
      for (const id of ids) cfg.setMcpEnabled(id, true);
      log.info('新增 MCP 伺服器', { count: ids.length });
      await d.configureMcp();
      return ids;
    },
    // 刪伺服器的確認框列出受影響的（UI-36 ⑤）：需要它的 Skill、預先允許了它的工具的任務（所有個人檔案的）
    'mcp.usage': (id) => {
      const sid = str(id, '伺服器');
      return {
        skills: d.skills
          .list()
          .filter((s) => s.mcp?.some((n) => n.id === sid))
          .map((s) => s.name),
        tasks: d.tasks.usingMcp(sid).map((t) => t.name),
      };
    },
    'mcp.delete': async (id) => {
      const sid = str(id, '伺服器');
      d.mcp.delete(sid);
      cfg.removeMcpEverywhere(sid);
      // 任務裡對它的預先允許一起拿掉；需要它的 Skill 留著，之後標「缺少 MCP」（2026-12-18 使用者決定）
      d.tasks.dropMcp(sid);
      log.info('刪除 MCP 伺服器');
      await d.configureMcp();
    },
    'mcp.setEnabled': async (args) => {
      const a = args as { serverId?: string; enabled?: boolean };
      const id = str(a?.serverId, '伺服器');
      if (!d.mcp.has(id)) throw new UserError('找不到這個伺服器');
      cfg.setMcpEnabled(id, !!a.enabled);
      log.info(a.enabled ? '啟用 MCP 伺服器' : '停用 MCP 伺服器');
      await d.configureMcp();
    },
    'mcp.setToolPermission': async (args) => {
      const a = args as { serverId?: string; tool?: string; permission?: McpPermission };
      d.mcp.setPermission(str(a?.serverId, '伺服器'), String(a?.tool ?? ''), a?.permission as McpPermission);
      log.info('修改 MCP 工具權限', { permission: a?.permission }); // 不記工具名稱
      await d.configureMcp();
    },
    'mcp.listTools': (serverId) => d.mcp.listTools(str(serverId, '伺服器')),
    // 重新連線：目前個人檔案那一條
    'mcp.reconnect': (serverId) => host.request('mcp.reconnect', checkEnabled(str(serverId, '伺服器'), resourceId())),
    // OAuth（09 §13）：作用在目前的個人檔案；登入只是開始（打開瀏覽器），結果用狀態事件通知
    'mcp.login': (serverId) => host.request('mcp.login', oauthTarget(serverId)),
    'mcp.cancelLogin': (serverId) => host.request('mcp.cancelLogin', oauthTarget(serverId)),
    'mcp.logout': async (serverId) => {
      const t = oauthTarget(serverId);
      d.mcp.deleteAuth(t.serverId, t.profileId);
      log.info('登出 MCP 伺服器');
      await host.request('mcp.logout', t);
    },
    // ---- Skill（第二版，07 §5.9、10 §8） ----
    'skills.list': () => {
      const on = new Set(cfg.skillsEnabled());
      return d.skills.list().map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        imported: !!s.importedFrom,
        enabled: on.has(s.id),
        missingMcp: missingMcp(s.mcp, resourceId()),
      }));
    },
    'skills.get': (id) => d.skills.get(str(id, 'Skill')),
    'skills.save': (a) => {
      const x = (a ?? {}) as { draft?: unknown; id?: unknown };
      return saveSkill(d, resourceId(), x.draft, x.id);
    },
    // 刪除的確認列出指定它的任務（UI-40）
    'skills.usage': (id) => ({ tasks: d.tasks.usingSkill(str(id, 'Skill')).map((t) => t.name) }),
    'skills.delete': (id) => deleteSkill(d, str(id, 'Skill')),
    'skills.setEnabled': (a) => {
      const x = (a ?? {}) as { id?: unknown; enabled?: unknown };
      const sid = str(x.id, 'Skill');
      d.skills.get(sid); // 確認存在
      cfg.setSkillEnabled(sid, x.enabled === true);
      d.onSkillsChanged();
      log.info(x.enabled === true ? '啟用 Skill' : '停用 Skill'); // 不記名稱
    },
    'skills.pickImport': async () => {
      const file = await d.pickSkillFile();
      return file ? d.skills.readImport(file) : null;
    },

    // 長期記憶（07 §6.2）：Agent 處理，Main 附上目前的個人檔案
    'memory.get': () => host.request('memory.get', { resourceId: resourceId() }),
    'memory.update': (arg) => {
      const o = (arg ?? {}) as { text?: unknown; base?: unknown };
      if (typeof o.text !== 'string' || (o.base !== undefined && typeof o.base !== 'string'))
        throw new UserError('記憶的內容不正確');
      return host.request('memory.update', {
        resourceId: resourceId(),
        text: o.text,
        ...(o.base !== undefined ? { base: o.base } : {}),
      });
    },
    // 任務（07 §5、10 §4.6）：目前個人檔案的錯過、等待中、已結束；標題從 Agent 的對話清單對（對話刪掉了是 null）
    'tasks.list': async (): Promise<TaskInfo[]> => {
      const rid = resourceId();
      const threads = (await host.request('threads.list', { resourceId: rid }).catch(() => null)) as
        { id: string; title: string }[] | null;
      return d.tasks.listFor(rid).map((task) => {
        const th = threads?.find((x) => x.id === task.threadId);
        return { task, ...(threads ? { threadTitle: th ? th.title || '新對話' : null } : {}) };
      });
    },
    // 設定頁新增或修改任務（09 §19）：目前的個人檔案。不屬於任何對話（2026-12-08：原本記成當時剛好開著的對話，
    // 點提醒通知會跳到不相干的對話）；對話中建立的走 Agent 那條（agent-requests.ts），記下那次回答的對話
    'tasks.save': (arg) => {
      const o = (arg ?? {}) as { draft?: unknown; id?: unknown; base?: unknown };
      return saveTask(d, resourceId(), null, o.draft, o.id, o.base);
    },
    'tasks.setPaused': (arg) => {
      const o = (arg ?? {}) as { id?: unknown; paused?: unknown };
      const id = str(o.id, '任務');
      // 指定的 Skill 刪掉了（UI-40）：先改成別的 Skill 才能繼續，不然每次到點又失敗
      const act = d.tasks.pendingOf(id, resourceId()).action;
      if (o.paused !== true && act.kind === 'run' && act.skill && !d.skills.ids().includes(act.skill.id))
        throw new UserError(`${SKILL_DELETED}，請先改成別的 Skill`);
      d.tasks.setPaused(id, resourceId(), o.paused === true);
      d.onTasksChanged();
      log.info(o.paused === true ? '暫停任務' : '繼續任務');
    },
    'tasks.remove': (id) => {
      d.tasks.remove(str(id, '任務'), resourceId());
      d.onTasksChanged();
      log.info('刪除任務');
    },
    // 馬上執行一次（不影響排程）：只有讓助理做事的，開新對話跟時間到一樣；手動的任務卡在對話裡跑（步驟 6）
    'tasks.runNow': (id) => {
      const t = d.tasks.runnableOf(str(id, '任務'), resourceId());
      if (t.action.kind !== 'run') throw new UserError('只提醒的任務不能馬上執行');
      const r = d.runTask(t);
      if (r === 'busy') throw new UserError(TASK_BUSY);
      return r;
    },
    // 錯過的按「知道了」
    'tasks.ack': (id) => {
      d.tasks.ack(str(id, '任務'), resourceId());
      d.onTasksChanged();
    },
    'threads.getCurrent': () => cfg.currentThread,
    // 沒給是新對話；給了要是對話 ID 的格式（全面檢查 05-11：原本什麼字串都收、存進設定），
    // 已經有的對話要是目前個人檔案的（全面檢查 12：跟讀、送出同一個檢查）
    'threads.setCurrent': async (threadId) => {
      if (threadId === null || threadId === undefined || threadId === '') return setCurrent(null);
      if (typeof threadId !== 'string' || !THREAD_ID_RE.test(threadId)) throw new UserError('找不到這段對話');
      await host.request('threads.check', { resourceId: resourceId(), threadId });
      return setCurrent(threadId);
    },

    // ---- LLM 提供者（06）：Main 保管；測試連線和清單交給 Agent ----
    'providers.list': () => cfg.listProviders(),
    'providers.save': async (input) => {
      const id = await cfg.saveProvider(input as ProviderInput);
      log.info('儲存 LLM 提供者', { kind: (input as ProviderInput).kind });
      return id;
    },
    'providers.delete': (id) => {
      cfg.deleteProvider(str(id, '提供者'));
      log.info('刪除 LLM 提供者');
    },
    'providers.setModel': (choice) => {
      cfg.setModel(choice as ModelChoice);
      log.info('選模型'); // 不記模型名稱
    },
    // 測試畫面上現在填的（還沒存）；查到的模型清單由畫面跟著「儲存」一起存（UI-35）
    'providers.test': (draft) => host.request('providers.test', { llm: cfg.llmForTest(draft as ProviderDraft) }),
    'providers.catalog': () => host.request('providers.catalog'),

    // ---- 個人檔案（10 §3、§5；09 §8） ----
    'profiles.list': () => {
      const missed = d.tasks.profilesWithMissed();
      return cfg.listProfiles().map((p) => ({ ...p, hasMissed: missed.has(p.id) }));
    },
    'profiles.getCurrent': () => cfg.currentProfile(),
    'profiles.setCurrent': (id) => {
      const skin = cfg.ballSkin();
      cfg.setCurrentProfile(str(id, '個人檔案'));
      // 換成這個個人檔案的設定和上次開著的對話；正在回答的不受影響（送出時就決定了，10 §5.2）
      onCurrentThreadChanged(cfg.currentThread);
      skinFollowsProfile(skin);
    },
    'profiles.switchTo': (id) => {
      const pid = str(id, '個人檔案');
      if (!cfg.listProfiles().some((p) => p.id === pid)) throw new UserError('找不到這個個人檔案');
      d.switchProfile(pid);
    },
    'profiles.create': (input) => {
      const i = (input ?? {}) as ProfileInput;
      // 一起帶來的授權資料夾（UI-39）：跟「加入資料夾」同一個檢查，有一個不行就整個不建
      const folders: string[] = [];
      for (const f of Array.isArray(i.folders) ? i.folders : []) {
        const r = checkFolderToAdd(String(f), folders, d.userData);
        if (!r.ok) throw new UserError(r.reason);
        folders.push(r.real);
      }
      const id = cfg.createProfile({ ...i, folders });
      log.info('新增個人檔案');
      return id;
    },
    'profiles.update': (u) => {
      cfg.updateProfile(u as ProfileUpdate);
      log.info('修改個人檔案', { fields: Object.keys((u ?? {}) as object).filter((k) => k !== 'id') }); // 只記改了哪些欄位，不記內容
    },
    'profiles.delete': async (id) => {
      const pid = str(id, '個人檔案');
      if (cfg.listProfiles().length <= 1) throw new UserError('至少要保留一個個人檔案');
      if (!cfg.listProfiles().some((p) => p.id === pid)) throw new UserError('找不到這個個人檔案');
      // Agent：停止它的回答、刪它的對話、清空記憶（09 §8 決定 ③）；Main：刪附件、移除、切到剩下的第一個
      const r = (await host.request('profiles.purge', { resourceId: pid })) as { threadIds?: string[] };
      d.mcp.deleteAuthForProfile(pid); // 它在 MCP 伺服器的登入（09 §13）
      for (const t of r?.threadIds ?? []) removeAttachments(d.userData, t);
      // 助理的資料夾（UI-34）：移到資源回收筒（裡面可能有使用者要的檔案，救得回來）
      const own = cfg.ownFolder(pid);
      if (fs.existsSync(own)) await d.trashItem(own);
      const wasCurrent = cfg.currentProfileId === pid;
      const skin = cfg.ballSkin();
      cfg.removeProfile(pid);
      // 它的任務一起刪掉、停掉計時（10 §5.3）
      if (d.tasks.removeProfile(pid)) d.onTasksChanged();
      log.info('刪除個人檔案', { threads: r?.threadIds?.length ?? 0 });
      if (wasCurrent) {
        onCurrentThreadChanged(cfg.currentThread);
        skinFollowsProfile(skin);
      }
      // 它啟用的 MCP 伺服器可能已經沒有任何個人檔案在用：重送設定（03 §3.8）
      await d.configureMcp();
    },

    // ---- 一般設定 ----
    'app.getSettings': () => ({ ...cfg.getSettings(), launchAtLogin: d.launchAtLogin() }),
    'app.finishOnboarding': () => {
      cfg.finishOnboarding();
      d.onOnboarded();
    },
    'app.setAppearance': (a) => {
      cfg.setAppearance(a as Appearance);
      d.applyAppearance(a as Appearance);
    },
    // 懸浮球的造型（09 §22）：畫面只拿得到解開的（skinsView）；暗號在這裡比對，原文不留
    'app.ballSkins': () => skinsView(d.skins(), cfg.ballSkin(), cfg.getSettings(), d.skinsFolder),
    'app.trySkinPhrase': async (text) => {
      if (typeof text !== 'string' || !text || text.length > 24) return false;
      const id = skinOfPhrase(d.skins(), await ballPhraseHash(text));
      if (!id) return false;
      d.applyBallSkin(cfg.toggleBallSkin(id));
      return true;
    },
    // 設定頁的造型區（09 §22）：換目前個人檔案的造型；只能選畫面拿得到的（目前用的、解開的、自己做的沒暗號的）
    'app.setBallSkin': (skin) => {
      const ok =
        skin === 'ball' ||
        (typeof skin === 'string' &&
          pickableSkins(d.skins(), cfg.ballSkin(), cfg.getSettings()).some((s) => s.id === skin));
      if (!ok) throw new UserError('沒有這個造型');
      const now = cfg.setBallSkin(skin as string);
      d.applyBallSkin(now);
      return now;
    },
    'app.openSkinsFolder': async () => {
      fs.mkdirSync(d.skinsFolder, { recursive: true });
      const err = await d.openPath(d.skinsFolder);
      if (err) throw new UserError('打不開造型資料夾');
    },
    'app.skinCssBad': (r) => {
      const o = (r ?? {}) as Record<string, unknown>;
      const [pack, css, reason] = [o.pack, o.css, o.reason];
      if (typeof pack !== 'string' || typeof css !== 'string' || typeof reason !== 'string') return;
      if (d.markSkinCssBad({ pack, css, reason })) d.applyBallSkin(cfg.ballSkin());
    },
    'app.reloadSkins': () => {
      d.reloadSkins();
      d.applyBallSkin(cfg.ballSkin());
    },
    'app.setMaxSteps': (n) => cfg.setMaxSteps(Number(n)),
    'app.setLaunchAtLogin': (on) => {
      cfg.setLaunchAtLogin(on === true);
      d.applyLaunchAtLogin(on === true);
    },
  };
  return { handlers, startTaskRun };
}
