// Agent 要 Main 代做的事（docs/03 §3.7）：一個功能一格，名稱就是白名單 AGENT_TO_MAIN_ALLOWED（少一格、多一格都編譯不過）。
// 都只動送出訊息那個個人檔案的（resourceId 先檢查）；存任務、存 Skill 跟設定頁同一份（actions.ts）
import { fmtTaskTime, fmtTrigger, isReminder, taskName, type AgentToMainFn, type Base64Image } from '@projecta/shared';
import { checkAccess } from '@projecta/shared/node';
import { profileOf, saveSkill, saveTask, type ActionDeps } from './actions.js';
import type { HandlerDeps } from './handlers.js';

interface AgentRequestDeps extends ActionDeps, Pick<HandlerDeps, 'mcp' | 'userData'> {
  /** 打開 MCP 登入網址（正式用系統瀏覽器） */
  openLoginPage: (u: URL) => Promise<void>;
  /** 縮小 MCP 工具回傳的大圖（Electron nativeImage，技術驗證 80） */
  shrinkImage: (data: string) => Base64Image | null;
  /** 移到資源回收筒（Electron shell.trashItem） */
  trashItem: (p: string) => Promise<void>;
}

type Args = { resourceId?: unknown; threadId?: unknown; id?: unknown; [k: string]: unknown };

export function createAgentRequests(d: AgentRequestDeps): Record<AgentToMainFn, (args: unknown) => unknown> {
  const { cfg, tasks, log } = d;
  const argsOf = (a: unknown): Args => (a && typeof a === 'object' ? (a as Args) : {});
  const threadOf = (a: Args) => (typeof a.threadId === 'string' && a.threadId ? a.threadId : null);

  return {
    // 對話中建立提醒只建單次提醒（重複的、讓助理做事的用 createTask，09 §19 決定 ①）
    'tasks.create': (args) => {
      const a = argsOf(args);
      const t = tasks.create({
        profileId: profileOf(cfg, a.resourceId),
        threadId: threadOf(a),
        at: a.at,
        text: a.text,
      });
      d.onTasksChanged();
      log.info('建立提醒');
      return { id: t.id, time: fmtTaskTime(t.trigger.at), text: t.action.text };
    },
    // 等待中的單次提醒和任務（2026-12-01 使用者問「有哪些任務」時只看得到提醒）
    'tasks.list': (args) =>
      tasks
        .listFor(profileOf(cfg, argsOf(args).resourceId))
        .filter((t) => t.status === 'pending')
        .map((t) =>
          isReminder(t)
            ? { id: t.id, type: '提醒', time: fmtTaskTime(t.trigger.at), text: t.action.text }
            : {
                id: t.id,
                type: '任務',
                // 名稱和內容分開給：只給名稱時，模型修改時會把名稱抄進內容、蓋掉原本的指令（技術驗證 78）
                name: taskName(t),
                time: fmtTrigger(t.trigger) + (t.paused ? '（已暫停）' : ''),
                text: t.action.kind === 'remind' ? t.action.text : t.action.prompt,
                what: t.action.kind === 'remind' ? '只提醒' : '讓助理做事',
              },
        ),
    // 修改、刪除前拿那一筆（09 §29）：只給這個個人檔案等待中的，沒有回 null
    'tasks.get': (args) => {
      const a = argsOf(args);
      const rid = profileOf(cfg, a.resourceId);
      const t = tasks.get(String(a.id ?? ''));
      if (!t || t.profileId !== rid || t.status !== 'pending') return null;
      return {
        id: t.id,
        type: isReminder(t) ? '提醒' : '任務',
        name: taskName(t),
        time: isReminder(t) ? fmtTaskTime(t.trigger.at) : fmtTrigger(t.trigger),
        draft: {
          name: t.name,
          trigger: t.trigger,
          action: t.action,
          notify: t.notify,
          ...(t.allow ? { allow: t.allow } : {}),
        },
      };
    },
    // 「建立任務」「修改任務」卡片按了「建立」「儲存變更」（09 §21 決定 ③、§29）：記下那次回答的對話
    'tasks.save': (args) => {
      const a = argsOf(args);
      return saveTask(d, profileOf(cfg, a.resourceId), threadOf(a), a.draft, a.id);
    },
    // 刪除（09 §29）：照設定頁的做法，單次提醒取消、任務刪除
    'tasks.remove': (args) => {
      const a = argsOf(args);
      const rid = profileOf(cfg, a.resourceId);
      const t = tasks.pendingOf(String(a.id ?? ''), rid);
      if (isReminder(t)) tasks.cancel(t.id, rid);
      else tasks.remove(t.id, rid);
      d.onTasksChanged();
      log.info(isReminder(t) ? '取消提醒' : '刪除任務');
      return { removed: t.id };
    },
    // 「新增 Skill」卡片按了「儲存」（09 §21 決定 ③）：在那次回答的個人檔案啟用
    'skills.save': (args) => {
      const a = argsOf(args);
      return saveSkill(d, profileOf(cfg, a.resourceId), a.draft, undefined);
    },
    // MCP 的 OAuth（09 §13）：Agent 交來登入資料（Mastra 換到、更新 Token 時），Main 加密保存；不記內容
    'mcp.saveAuth': async (args) => {
      const a = argsOf(args);
      const sid = String(a.serverId ?? '');
      if (!d.mcp.isOAuth(sid)) throw new Error('找不到這個伺服器');
      const pid = profileOf(cfg, a.profileId);
      const data = Object.fromEntries(
        Object.entries((a.data ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
      );
      await d.mcp.saveAuth(sid, pid, data);
      return null;
    },
    // 打開登入網址：只接受 https（本機 127.0.0.1、localhost 可以 http）
    'mcp.openAuthUrl': async (args) => {
      const u = new URL(String(argsOf(args).url ?? ''));
      const local = ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
      if (!(u.protocol === 'https:' || (u.protocol === 'http:' && local))) throw new Error('登入網址不正確');
      await d.openLoginPage(u);
      log.info('打開 MCP 登入網址'); // 不記網址
      return null;
    },
    // MCP 工具回傳的圖片超過上限：縮小再給模型看（技術驗證 80）；只記大小
    'images.shrink': (args) => {
      const data = argsOf(args).data;
      if (typeof data !== 'string') throw new Error('圖片的內容不正確');
      const r = d.shrinkImage(data);
      log.info('縮小工具的圖片', { from: data.length, to: r?.data.length ?? null });
      return r;
    },
    // 移到資源回收筒：再檢查一次送出訊息那個個人檔案的白名單（沒帶個人檔案不會退回目前的）
    'files.trash': async (args) => {
      const a = argsOf(args);
      const paths = Array.isArray(a.paths) ? a.paths.map(String) : [];
      const folders = cfg.folders(profileOf(cfg, a.resourceId));
      for (const p of paths) {
        const r = checkAccess(p, folders, d.userData);
        if (!r.ok) throw new Error(r.reason);
        await d.trashItem(r.real);
      }
      log.info('移到資源回收筒', { count: paths.length });
      return { trashed: paths.length };
    },
  };
}
