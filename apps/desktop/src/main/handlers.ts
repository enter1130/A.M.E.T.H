// 畫面送來的請求怎麼處理（docs/03 §3.3）：Main 自己處理的留下，要交給 Agent 的附上設定（含 Key）再轉過去
import type {
  AgentChatSendArgs,
  ApprovalLogin,
  ChatSendArgs,
  ChatSendResult,
  ChatSent,
  SkillDraft,
  LiveRunEvents,
  ModelChoice,
  ProfileUpdate,
  ProviderInput,
  ProviderTestResult,
  ThreadMessage,
  AttachmentInfo,
  TaskInfo,
  Appearance,
  BallSkin,
  ProfileInput,
} from '@projecta/shared';
import {
  ballPhraseHash,
  dueAt,
  isExecutable,
  localPath,
  taskName,
  webLink,
  type Task,
  type TaskDraft,
} from '@projecta/shared';
import type { Logger } from '@projecta/shared/node';
import type { AgentHost } from './agent-host.js';
import { UserError, type ConfigStore } from './store/config.js';
import { skinOfPhrase, skinsView, type SkinLoad } from './skins.js';
import { checkAccess, checkFolderToAdd, isInside, pasteDir } from '@projecta/shared/node';
import {
  attachmentUrl,
  type McpPermission,
  type McpServerInfo,
  type McpServerInput,
  type McpStatus,
} from '@projecta/shared';
import { authOf, type McpStore } from './store/mcp.js';
import type { ActivityControl } from './activity-control.js';
import type { SkillStore } from './store/skills.js';
import type { TaskStore } from './store/tasks.js';
import { taskPrompt } from './task-runner.js';
import {
  AttachmentError,
  attachmentsDir,
  newThreadId,
  prepareAttachments,
  removeAttachments,
  THREAD_ID_RE,
} from './attachments.js';

import fs from 'node:fs';
import path from 'node:path';

/** 任務執行送出的內容（task-runner.ts → tasks.startRun） */
export interface StartTaskRun {
  profileId: string;
  text: string;
  skillId?: string;
  allow?: string[];
  /** 新對話（時間到的任務）：固定標題、記任務；任務卡在目前的對話裡跑就不帶，改帶 threadId */
  task?: AgentChatSendArgs['task'];
  threadId?: string;
}

export interface HandlerDeps {
  /** 任務馬上執行一次（task-runner 的排隊） */
  runTask: (t: Task) => void;
  /** 任務卡在對話裡跑：記一筆執行、追蹤結束（task-runner） */
  trackTaskCard: (t: Task, runId: string, threadId: string) => void;
  host: AgentHost;
  cfg: ConfigStore;
  log: Logger;
  /** 送出了：通知所有視窗；記著這個回答屬於哪個個人檔案（接回暫停的回答時用，09 §21） */
  onChatSent: (sent: ChatSent, profileId: string) => void;
  /** 暫停中、等這個確認的回答：哪個回答、對話、個人檔案、Main 手上最後的流水號（09 §21） */
  parkedRun: (
    toolCallId: string,
  ) => { runId: string; threadId: string; profileId: string; seq: number; login?: ApprovalLogin } | null;
  /** 進行中的回答（chat.live）：送出通知和到目前為止的事件 */
  liveRuns: () => LiveRunEvents[];
  /** 目前的對話改變時通知所有視窗（03 §7） */
  onCurrentThreadChanged: (threadId: string | null) => void;
  /** 個人檔案清單或目前的個人檔案改變時通知所有視窗（profiles.onChanged） */
  onProfilesChanged: () => void;
  /** 套用外觀（Electron nativeTheme）並通知所有視窗 */
  applyAppearance: (a: Appearance) => void;
  /** 懸浮球的角色換了（09 §22）：換系統匣圖示並通知所有視窗 */
  applyBallSkin: (skin: BallSkin) => void;
  /** 讀到的造型包（09 §22） */
  skins: () => SkinLoad;
  /** 自己做的造型包放的資料夾（<userData>/skins） */
  skinsFolder: string;
  /** 重新讀造型包 */
  reloadSkins: () => void;
  /** App 資料夾（檔案工具一律不能碰，07 §3.3） */
  userData: string;
  /** 打開系統的「選擇資料夾」視窗；取消回傳 null */
  pickFolder: () => Promise<string | null>;
  /** 打開系統的選檔視窗選 SKILL.md（Skill 匯入）；取消回傳 null */
  pickSkillFile: () => Promise<string | null>;
  /** 開發時：folders.add 可以直接給路徑（畫面測試用，CDP 操作不了系統視窗）；打包後是 false */
  allowFolderArg: boolean;
  /** 用系統預設程式開啟、在資料夾中顯示（Electron shell） */
  openPath: (p: string) => Promise<string>;
  showInFolder: (p: string) => void;
  /** 剪貼簿裡的圖片（Electron clipboard.readImage）轉成 PNG；沒有圖片回傳 null */
  readClipboardImage: () => Promise<Buffer | null>;
  openExternal: (url: string) => Promise<void>;
  /** 電腦使用習慣（09 §16） */
  activity: ActivityControl;
  /** Skill（第二版，09 §17） */
  skills: SkillStore;
  /** MCP 伺服器設定（07 §7） */
  mcp: McpStore;
  /** Agent 最後回報的伺服器狀態 */
  mcpStatus: (serverId: string, profileId?: string) => McpStatus | undefined;
  /** 這個伺服器 × 個人檔案登入好了：接回等它驗證身分的回答（UI-14） */
  resumeLogin: (serverId: string, profileId: string) => void;
  /** 把所有個人檔案有啟用的伺服器送給 Agent（mcp.configure，03 §3.8） */
  configureMcp: () => Promise<void>;
  /** 任務（07 §5）：保存和計時都在 Main */
  tasks: TaskStore;
  /** 任務新增、取消、刪除後重算計時並通知畫面 */
  onTasksChanged: () => void;
  /** 開機自動啟動：寫進系統（dev 模式不寫，只存設定，09 §9） */
  applyLaunchAtLogin: (on: boolean) => void;
}

type Handler = (args: unknown) => unknown;

const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new UserError(`缺少${what}`);
  return v;
};

export function createHandlers(d: HandlerDeps): Record<string, Handler> {
  const { host, cfg, log, onCurrentThreadChanged } = d;
  /** 換了個人檔案（09 §22）：懸浮球、系統匣換成那個個人檔案的造型；跟原本一樣就不動（不播換造型的動畫） */
  const skinFollowsProfile = (before: string) => {
    if (cfg.ballSkin() !== before) d.applyBallSkin(cfg.ballSkin());
  };
  /** 檔案標籤要開的檔案：只接受目前個人檔案白名單內的路徑（03 §2.3） */
  const allowedFile = async (p: unknown): Promise<string> => {
    if (typeof p !== 'string') throw new UserError('找不到檔案');
    // 對話的附件（App 保存的複本）：要在 attachments/<對話ID>/ 裡，而且是目前個人檔案的對話（03 §2.3，2026-11-26）
    const attRoot = path.join(d.userData, 'attachments');
    if (isInside(path.resolve(p), attRoot)) {
      const real = fs.existsSync(p) ? fs.realpathSync.native(p) : '';
      const rel = real ? path.relative(fs.realpathSync.native(attRoot), real).split(path.sep) : [];
      const tid = rel[0] ?? '';
      if (rel.length !== 2 || rel.includes('..') || !THREAD_ID_RE.test(tid)) throw new UserError('找不到檔案');
      const mine = (await host.request('threads.list', { resourceId: resourceId() })) as { id: string }[];
      if (!mine.some((t) => t.id === tid)) throw new UserError('找不到檔案');
      return real;
    }
    const r = checkAccess(p, cfg.folders(), d.userData);
    if (!r.ok) throw new UserError('不在授權資料夾內');
    if (!fs.existsSync(r.real)) throw new UserError('找不到檔案');
    return r.real;
  };
  const resourceId = () => cfg.currentProfile().id;

  /**
   * Skill 需要、但這個個人檔案沒開啟的 MCP 伺服器名稱（07 §5.9 ⑤）：伺服器還在就用現在的名稱，不在了（別台電腦匯入、被刪掉）用 Skill 裡記的
   */
  const missingMcp = (needs: readonly { id: string; name: string }[] | undefined, profileId: string): string[] => {
    if (!needs?.length) return [];
    const on = new Set(cfg.mcpEnabled(profileId).filter((id) => d.mcp.has(id)));
    const names = new Map(d.mcp.list().map((s) => [s.id, s.name]));
    return needs.filter((n) => !on.has(n.id)).map((n) => names.get(n.id) ?? n.name);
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
    if (skillId && !enabled.includes(skillId)) throw new UserError('這個 Skill 沒有在這個個人檔案啟用');
    if (skillId) {
      const miss = missingMcp(d.skills.get(skillId).mcp, profileId);
      if (miss.length) throw new UserError(`這個 Skill 需要的 MCP 伺服器，這個個人檔案還沒開啟：${miss.join('、')}`);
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
      folders: cfg.folders(profileId),
      // 這個個人檔案啟用的 MCP 伺服器（07 §7.3）
      mcpServers: cfg.mcpEnabled(profileId).filter((id) => d.mcp.has(id)),
      // 這個個人檔案啟用的 Skill（07 §5.9）
      ...(paths.length ? { skills: paths } : {}),
      ...(skillId ? { skill: { id: skillId, name: d.skills.get(skillId).name } } : {}),
      appDataDir: d.userData,
    };
  };
  /** 暫停中、要重新驗證身分的回答：登入哪個伺服器、哪個個人檔案（那個回答的） */
  const loginTarget = (run: { profileId: string; login?: ApprovalLogin }) => ({
    serverId: String(run.login?.serverId ?? ''),
    profileId: run.login?.profileId ?? run.profileId,
  });
  /** OAuth 的對象：目前個人檔案、有啟用的 OAuth 伺服器 */
  const oauthTarget = (serverId: unknown) => {
    const id = str(serverId, '伺服器');
    if (!d.mcp.isOAuth(id)) throw new UserError('這個伺服器不是用瀏覽器登入');
    if (!cfg.mcpEnabled().includes(id)) throw new UserError('這個個人檔案沒有啟用這個伺服器');
    return { serverId: id, profileId: resourceId() };
  };
  const setCurrent = (id: string | null) => {
    if (cfg.currentThread === id) return;
    cfg.setCurrentThread(id);
    onCurrentThreadChanged(id);
  };

  return {
    // ---- 對話 ----
    'chat.send': async (args) => {
      const a = args as ChatSendArgs;
      // 任務卡（09 §19 決定 ⑤）：打 / 選的任務，在目前的對話裡跑；補充的話可以空白（提問氣泡寫「執行「名稱」」）
      const card = a?.task ? d.tasks.get(String(a.task)) : undefined;
      if (a?.task && (!card || card.profileId !== cfg.currentProfile().id || card.status !== 'pending'))
        throw new UserError('找不到這個任務，可能已經刪除了');
      if (card && card.action.kind !== 'run') throw new UserError('只提醒的任務不能在對話裡執行');
      const typed = typeof a?.text === 'string' ? a.text : '';
      const text = card && !typed.trim() ? `執行「${taskName(card)}」` : typed;
      // 一定要輸入問題；只有附件不能送（10 §6.4，2026-11-26）
      if (!text.trim()) throw new UserError('請輸入問題');
      // 對話 ID：畫面送來的先檢查格式（之後拿來當附件資料夾名稱）；新對話由 Main 產生（附件要先複製到這個對話的資料夾）
      if (a.threadId && !THREAD_ID_RE.test(a.threadId)) throw new UserError('對話 ID 不正確');
      const threadId = a.threadId || newThreadId();
      // Main 附上目前個人檔案的設定；還沒設定 LLM 就在這裡擋下，不建立對話
      const cardSkill = card?.action.kind === 'run' ? card.action.skill?.id : undefined;
      const base = agentArgs(cfg.currentProfile().id, threadId, text, cardSkill ?? (a.skill || undefined));
      const attachments = (() => {
        try {
          return prepareAttachments(a.attachments, threadId, d.userData, base.llm.vision);
        } catch (e) {
          throw e instanceof AttachmentError ? new UserError(e.message) : e;
        }
      })();
      const taskCard = card ? { id: card.id, name: taskName(card), prompt: taskPrompt(card) } : undefined;
      const req: AgentChatSendArgs = {
        ...base,
        ...(attachments.length ? { attachments } : {}),
        ...(taskCard ? { taskCard, ...(card?.allow?.length ? { allow: card.allow } : {}) } : {}),
      };
      let r: ChatSendResult;
      try {
        r = (await host.request('chat.send', req)) as ChatSendResult;
      } catch (e) {
        // 送不出去（例如 Agent 沒有回應）：剛複製的檔案也刪掉
        for (const x of attachments) fs.rmSync(x.path, { force: true });
        throw e;
      }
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
          ...(req.skill ? { skill: req.skill } : {}),
          ...(taskCard ? { taskCard } : {}),
        },
        req.resourceId,
      );
      // 任務卡也記一筆執行（設定頁「最近執行」），結束時由任務執行那邊更新狀態
      if (card) d.trackTaskCard(card, r.runId, r.threadId);
      return { ...r, ...(shown.length ? { attachments: shown } : {}) };
    },
    'chat.live': () => d.liveRuns(),
    // 任務執行（09 §19 決定 ②，不開放給畫面）：照 chat.send 的路送出，用任務所屬的個人檔案；新對話先建好（固定標題、任務），帶預先允許
    'tasks.startRun': async (arg) => {
      const o = arg as StartTaskRun;
      const threadId = o.threadId ?? newThreadId();
      const req: AgentChatSendArgs = {
        ...agentArgs(o.profileId, threadId, o.text, o.skillId),
        ...(o.allow?.length ? { allow: o.allow } : {}),
        ...(o.task ? { task: o.task } : {}),
      };
      const r = (await host.request('chat.send', req)) as ChatSendResult;
      d.onChatSent(
        { runId: r.runId, threadId: r.threadId, text: o.text, ...(req.skill ? { skill: req.skill } : {}) },
        o.profileId,
      );
      return r;
    },
    'chat.stop': (args) => host.request('chat.stop', args),
    // 回覆確認（09 §21）：接回暫停中的回答。設定用那個對話所屬個人檔案的（不是目前選的）；任務的那次帶任務的預先允許
    'chat.respondApproval': (args) => {
      const a = args as { toolCallId?: string; decision?: string; content?: unknown };
      if (!['allow', 'allowAlways', 'deny'].includes(String(a?.decision))) throw new UserError('決定不正確');
      const run = d.parkedRun(String(a?.toolCallId ?? ''));
      if (!run) throw new UserError('這個確認已經結束了');
      // 「需要驗證身分」按了取消：瀏覽器那邊的登入也停掉（不等 5 分鐘逾時）
      if (run.login && a.decision === 'deny') void host.request('mcp.cancelLogin', loginTarget(run)).catch(() => {});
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

    // 「需要驗證身分」的卡（UI-14）：登入那個回答的個人檔案（不是目前選的）；登入完成由 index.ts 接回那個回答。
    // 已經登入好了（例如在設定頁先登入了）就直接接回
    'chat.verifyLogin': async (args) => {
      const a = args as { toolCallId?: string; reopen?: boolean };
      const run = d.parkedRun(String(a?.toolCallId ?? ''));
      if (!run?.login) throw new UserError('這個確認已經結束了');
      const t = loginTarget(run);
      const s = d.mcpStatus(t.serverId, t.profileId);
      if (s?.state === 'connected' && !s.loggingIn) return d.resumeLogin(t.serverId, t.profileId);
      if (a.reopen) await host.request('mcp.cancelLogin', t).catch(() => {});
      await host.request('mcp.login', t);
    },

    // ---- 授權資料夾（07 §7.5） ----
    'folders.list': () => cfg.folders(),
    'folders.add': async (arg) => {
      const picked = d.allowFolderArg && typeof arg === 'string' ? arg : await d.pickFolder();
      if (!picked) return { added: null };
      const r = checkFolderToAdd(picked, cfg.folders(), d.userData);
      if (!r.ok) return { added: null, reason: r.reason };
      cfg.addFolder(r.real);
      log.info('加入授權資料夾'); // 不記路徑（08 §3）
      return { added: r.real };
    },
    'folders.remove': (p) => {
      cfg.removeFolder(String(p ?? ''));
      log.info('移除授權資料夾');
    },
    'app.openPath': async (p) => {
      const err = await d.openPath(await allowedFile(p));
      if (err) throw new UserError('沒有程式可以開啟這個檔案');
    },
    'app.showInFolder': async (p) => d.showInFolder(await allowedFile(p)),
    // 貼上圖片（Ctrl+V，2026-12-08）：截圖這類沒有檔案的，讀剪貼簿存成 PNG，當一般附件用（送出時照常檢查、複製）
    'app.pasteImage': async () => {
      const png = await d.readClipboardImage();
      if (!png?.length) throw new UserError('剪貼簿裡沒有圖片');
      const dir = pasteDir(d.userData);
      fs.mkdirSync(dir, { recursive: true });
      const n = new Date();
      const two = (x: number) => String(x).padStart(2, '0');
      const base = `貼上的圖片 ${n.getFullYear()}-${two(n.getMonth() + 1)}-${two(n.getDate())} ${two(n.getHours())}-${two(n.getMinutes())}-${two(n.getSeconds())}`;
      let name = `${base}.png`;
      for (let i = 2; fs.existsSync(path.join(dir, name)); i++) name = `${base} (${i}).png`;
      const file = path.join(dir, name);
      fs.writeFileSync(file, png);
      return { path: file, name, size: png.length };
    },
    // 回答裡的本機檔案連結（08 §1，2026-11-30）：授權資料夾或附件裡、不是執行檔 → 用預設程式開；其他的 → 在資料夾中顯示（不執行）；不記路徑
    'app.openLocalLink': async (href) => {
      const p = localPath(href);
      if (!p) throw new UserError('這個連結不能打開');
      if (!fs.existsSync(p)) throw new UserError('找不到檔案');
      if (!isExecutable(p)) {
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
      // 附件補上複本的完整路徑（點檔案標籤開啟用）
      if (!THREAD_ID_RE.test(id)) return msgs;
      const dir = attachmentsDir(d.userData, id);
      const withPath = (list: AttachmentInfo[]) =>
        list.map((x) => (x.file && x.file === path.basename(x.file) ? { ...x, path: path.join(dir, x.file) } : x));
      return msgs.map((m) => ({
        ...m,
        ...(m.attachments?.length ? { attachments: withPath(m.attachments) } : {}),
        // 被打斷的回答（技術驗證 49）：重試時再送一次這些附件
        ...(m.interrupted?.attachments?.length
          ? { interrupted: { ...m.interrupted, attachments: withPath(m.interrupted.attachments) } }
          : {}),
      }));
    },
    'threads.delete': async (threadId) => {
      const id = str(threadId, '對話');
      await host.request('threads.delete', { resourceId: resourceId(), threadId: id });
      // 附件一起刪（07 §4.7）
      removeAttachments(d.userData, id);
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
      const anywhere = cfg.mcpEnabledAnywhere();
      const pid = resourceId();
      return d.mcp.list().map((s) => ({
        id: s.id,
        name: s.name,
        type: s.type,
        auth: authOf(s),
        ...(s.oauthClientId ? { oauthClientId: s.oauthClientId } : {}),
        ...(s.oauthClientSecret ? { oauthClientSecretSet: true } : {}),
        ...(s.command ? { command: s.command, args: s.args ?? [] } : {}),
        ...(s.url ? { url: s.url } : {}),
        secretNames: s.secretNames,
        enabled: enabled.has(s.id),
        // OAuth 伺服器看目前個人檔案的那份（登入跟著個人檔案，09 §13）
        status: anywhere.has(s.id)
          ? (d.mcpStatus(s.id, s.auth === 'oauth' ? pid : undefined) ?? { serverId: s.id, state: 'connecting' })
          : { serverId: s.id, state: 'off' },
      }));
    },
    'mcp.save': async (input) => {
      const a = input as McpServerInput;
      const isNew = !a?.id;
      const id = await d.mcp.save(a);
      // 新增後自動在目前的個人檔案啟用（07 §7.2）
      if (isNew) cfg.setMcpEnabled(id, true);
      log.info(isNew ? '新增 MCP 伺服器' : '修改 MCP 伺服器', { type: a.type }); // 不記名稱、指令和機密（08 §3）
      await d.configureMcp();
      return id;
    },
    'mcp.delete': async (id) => {
      d.mcp.delete(str(id, '伺服器'));
      cfg.removeMcpEverywhere(String(id));
      await d.configureMcp();
    },
    'mcp.setEnabled': async (args) => {
      const a = args as { serverId?: string; enabled?: boolean };
      const id = str(a?.serverId, '伺服器');
      if (!d.mcp.has(id)) throw new UserError('找不到這個伺服器');
      cfg.setMcpEnabled(id, !!a.enabled);
      await d.configureMcp();
    },
    'mcp.setToolPermission': async (args) => {
      const a = args as { serverId?: string; tool?: string; permission?: McpPermission };
      d.mcp.setPermission(str(a?.serverId, '伺服器'), String(a?.tool ?? ''), a?.permission as McpPermission);
      await d.configureMcp();
    },
    'mcp.listTools': (serverId) => host.request('mcp.listTools', { serverId: str(serverId, '伺服器') }),
    'mcp.reconnect': (serverId) => host.request('mcp.reconnect', { serverId: str(serverId, '伺服器') }),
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
      const x = (a ?? {}) as { draft?: SkillDraft; id?: unknown };
      if (!x.draft || typeof x.draft !== 'object') throw new UserError('Skill 的內容不正確');
      const isNew = typeof x.id !== 'string' || !x.id;
      const id = d.skills.save(x.draft, isNew ? undefined : String(x.id));
      // 新增的在建立它的個人檔案自動啟用，其他個人檔案預設關閉（09 §17 決定 ④）
      if (isNew) cfg.setSkillEnabled(id, true);
      log.info(isNew ? '新增 Skill' : '修改 Skill'); // 不記名稱和內容
      return id;
    },
    'skills.delete': (id) => {
      const sid = str(id, 'Skill');
      d.skills.delete(sid);
      cfg.removeSkillEverywhere(sid);
      log.info('刪除 Skill');
    },
    'skills.setEnabled': (a) => {
      const x = (a ?? {}) as { id?: unknown; enabled?: unknown };
      const sid = str(x.id, 'Skill');
      d.skills.get(sid); // 確認存在
      cfg.setSkillEnabled(sid, x.enabled === true);
    },
    'skills.pickImport': async () => {
      const file = await d.pickSkillFile();
      return file ? d.skills.readImport(file) : null;
    },

    // ---- 電腦使用習慣（09 §16） ----
    'activity.get': () => d.activity.info(),
    'activity.set': (u) => {
      const a = (u ?? {}) as { enabled?: unknown; time?: unknown; keywords?: unknown };
      return d.activity.set({
        ...(typeof a.enabled === 'boolean' ? { enabled: a.enabled } : {}),
        ...(typeof a.time === 'string' ? { time: a.time } : {}),
        ...(Array.isArray(a.keywords) ? { keywords: a.keywords.map(String) } : {}),
      });
    },
    'activity.today': () => d.activity.today(),
    'activity.remove': (a) => {
      const x = (a ?? {}) as { app?: unknown; title?: unknown };
      d.activity.remove(String(x.app ?? ''), String(x.title ?? ''));
    },
    'activity.pause': (on) => d.activity.pause(on === true),
    // 長期記憶（07 §6.2）：Agent 處理，Main 附上目前的個人檔案
    'memory.get': () => host.request('memory.get', { resourceId: resourceId() }),
    'memory.update': (text) => {
      if (typeof text !== 'string') throw new UserError('記憶的內容不正確');
      return host.request('memory.update', { resourceId: resourceId(), text });
    },
    // 任務（07 §5、10 §4.6）：目前個人檔案的錯過和等待中；標題從 Agent 的對話清單對（對話刪掉了是 null）
    'tasks.list': async (): Promise<TaskInfo[]> => {
      const rid = resourceId();
      const threads = (await host.request('threads.list', { resourceId: rid }).catch(() => null)) as
        { id: string; title: string }[] | null;
      // 單次提醒、重複的、手動的、讓助理做事的都列（09 §19 步驟 5）；task 是完整的內容
      return d.tasks.listFor(rid).map((t) => {
        const th = threads?.find((x) => x.id === t.threadId);
        return {
          id: t.id,
          text: taskName(t),
          at: dueAt(t) ?? '',
          task: t,
          status: t.status === 'missed' ? 'missed' : 'pending',
          threadId: t.threadId,
          ...(threads ? { threadTitle: th ? th.title || '新對話' : null } : {}),
        };
      });
    },
    // 設定頁新增或修改任務（09 §19）：目前的個人檔案。不屬於任何對話（2026-12-08：原本記成當時剛好開著的對話，
    // 點提醒通知會跳到不相干的對話）；對話中建立的走 Agent 那條（index.ts），記下那次回答的對話
    'tasks.save': (arg) => {
      const o = (arg ?? {}) as { draft?: TaskDraft; id?: unknown };
      const t = d.tasks.save(resourceId(), null, o.draft as TaskDraft, typeof o.id === 'string' ? o.id : undefined);
      d.onTasksChanged();
      log.info(o.id ? '修改任務' : '新增任務');
      return t.id;
    },
    'tasks.setPaused': (arg) => {
      const o = (arg ?? {}) as { id?: unknown; paused?: unknown };
      d.tasks.setPaused(str(o.id, '任務'), resourceId(), o.paused === true);
      d.onTasksChanged();
    },
    'tasks.remove': (id) => {
      d.tasks.remove(str(id, '任務'), resourceId());
      d.onTasksChanged();
      log.info('刪除任務');
    },
    // 馬上執行一次（不影響排程）：只有讓助理做事的，開新對話跟時間到一樣；手動的任務卡在對話裡跑（步驟 6）
    'tasks.runNow': (id) => {
      const t = d.tasks.get(str(id, '任務'));
      if (!t || t.profileId !== resourceId() || t.status !== 'pending')
        throw new UserError('找不到這個任務，可能已經刪除了');
      if (t.action.kind !== 'run') throw new UserError('只提醒的任務不能馬上執行');
      d.runTask(t);
    },
    'tasks.cancel': (id) => {
      d.tasks.cancel(str(id, '任務'), resourceId());
      d.onTasksChanged();
    },
    'threads.getCurrent': () => cfg.currentThread,
    'threads.setCurrent': (threadId) => setCurrent(typeof threadId === 'string' && threadId ? threadId : null),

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
    'providers.setApiKey': async (args) => {
      const a = args as { providerId?: string; key?: string };
      await cfg.setApiKey(str(a?.providerId, '提供者'), String(a?.key ?? ''));
      log.info('更新 API Key'); // 不記 Key
    },
    'providers.setModel': (choice) => cfg.setModel(choice as ModelChoice),
    'providers.test': async (id) => {
      const pid = str(id, '提供者');
      const r = (await host.request('providers.test', { llm: cfg.llmForProvider(pid) })) as ProviderTestResult;
      cfg.setServerModels(pid, r.models, r.modelContext);
      return r;
    },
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
      d.onProfilesChanged();
      onCurrentThreadChanged(cfg.currentThread);
      skinFollowsProfile(skin);
    },
    'profiles.create': (input) => {
      const id = cfg.createProfile(input as ProfileInput);
      log.info('新增個人檔案');
      d.onProfilesChanged();
      return id;
    },
    'profiles.update': (u) => {
      cfg.updateProfile(u as ProfileUpdate);
      d.onProfilesChanged();
    },
    'profiles.delete': async (id) => {
      const pid = str(id, '個人檔案');
      if (cfg.listProfiles().length <= 1) throw new UserError('至少要保留一個個人檔案');
      if (!cfg.listProfiles().some((p) => p.id === pid)) throw new UserError('找不到這個個人檔案');
      // Agent：停止它的回答、刪它的對話、清空記憶（09 §8 決定 ③）；Main：刪附件、移除、切到剩下的第一個
      const r = (await host.request('profiles.purge', { resourceId: pid })) as { threadIds?: string[] };
      d.mcp.deleteAuthForProfile(pid); // 它在 MCP 伺服器的登入（09 §13）
      d.activity.profileDeleted(pid); // 電腦使用習慣記到它的話就關掉、刪資料（09 §16 決定 ⑥）
      for (const t of r?.threadIds ?? []) removeAttachments(d.userData, t);
      const wasCurrent = cfg.currentProfileId === pid;
      const skin = cfg.ballSkin();
      cfg.removeProfile(pid);
      // 它的任務一起刪掉、停掉計時（10 §5.3）
      if (d.tasks.removeProfile(pid)) d.onTasksChanged();
      log.info('刪除個人檔案', { threads: r?.threadIds?.length ?? 0 });
      d.onProfilesChanged();
      if (wasCurrent) {
        onCurrentThreadChanged(cfg.currentThread);
        skinFollowsProfile(skin);
      }
      // 它啟用的 MCP 伺服器可能已經沒有任何個人檔案在用：重送設定（03 §3.8）
      await d.configureMcp();
    },

    // ---- 一般設定 ----
    'app.getSettings': () => cfg.getSettings(),
    'app.finishOnboarding': () => cfg.finishOnboarding(),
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
          skinsView(d.skins(), cfg.ballSkin(), cfg.getSettings()).skins.some((s) => s.id === skin));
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
}
