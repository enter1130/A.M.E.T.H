// Agent 要 Main 代做的事（docs/03 §3.7）：一個功能一格，名稱就是白名單 AGENT_TO_MAIN_ALLOWED（少一格、多一格都編譯不過）。
// 都只動送出訊息那個個人檔案的（resourceId 先檢查）；存任務、存 Skill 跟設定頁同一份（actions.ts）
import { fmtTrigger, skillUsageText, type AgentToMainFn, type Base64Image, type Task } from '@projecta/shared';
import { checkTrash } from '@projecta/shared/node';
import { checkedProfileId, deleteSkill, saveSkill, saveTask, type ActionDeps } from './actions.js';
import type { HandlerDeps } from './handlers.js';
import { UserError } from './store/config.js';

interface AgentRequestDeps extends ActionDeps, Pick<HandlerDeps, 'mcp' | 'userData'> {
  /** 打開 MCP 登入網址（正式用系統瀏覽器） */
  openLoginPage: (u: URL) => Promise<void>;
  /** 縮小 MCP 工具回傳的大圖（Electron nativeImage，技術驗證 80） */
  shrinkImage: (data: string) => Base64Image | null;
  /** 移到資源回收筒（Electron shell.trashItem） */
  trashItem: (p: string) => Promise<void>;
}

const STATUS_TEXT: Record<Task['status'], string> = { pending: '等待中', missed: '錯過了', ended: '已結束' };

/**
 * 給助理看的一筆任務（listTasks 的每一筆、修改和刪除前拿的那一筆都是這個樣子，技術驗證 101）。
 * 名稱和內容分開給：只給名稱時，模型修改時會把名稱抄進內容、蓋掉原本的指令（技術驗證 78）
 */
const brief = (t: Task) => ({
  id: t.id,
  name: t.name,
  time: fmtTrigger(t.trigger) + (t.paused ? '（已暫停）' : ''),
  text: t.action.kind === 'remind' ? t.action.text : t.action.prompt,
  what: t.action.kind === 'remind' ? '只提醒' : '讓助理做事',
  status: STATUS_TEXT[t.status],
});

type Args = { resourceId?: unknown; threadId?: unknown; id?: unknown; [k: string]: unknown };

export function createAgentRequests(d: AgentRequestDeps): Record<AgentToMainFn, (args: unknown) => unknown> {
  const { cfg, tasks, log } = d;
  const argsOf = (a: unknown): Args => (a && typeof a === 'object' ? (a as Args) : {});
  const threadOf = (a: Args) => (typeof a.threadId === 'string' && a.threadId ? a.threadId : null);

  return {
    // 這個個人檔案的任務，跟設定頁「任務」同一份（錯過了、等待中、已結束）
    'tasks.list': (args) => tasks.listFor(checkedProfileId(cfg, argsOf(args).resourceId)).map(brief),
    // 修改、刪除前拿那一筆（09 §29）：這個個人檔案的都給（清單上看得到的都拿得到），沒有回 null
    'tasks.get': (args) => {
      const a = argsOf(args);
      const rid = checkedProfileId(cfg, a.resourceId);
      const t = tasks.get(String(a.id ?? ''));
      if (!t || t.profileId !== rid) return null;
      return {
        ...brief(t),
        draft: {
          name: t.name,
          trigger: t.trigger,
          action: t.action,
          ...(t.notify === undefined ? {} : { notify: t.notify }),
          ...(t.allow ? { allow: t.allow } : {}),
          ...(t.paused ? { paused: true } : {}),
        },
      };
    },
    // 「建立任務」「修改任務」卡片按了「建立」「儲存變更」（09 §21 決定 ③、§29）：記下那次回答的對話
    'tasks.save': (args) => {
      const a = argsOf(args);
      return saveTask(d, checkedProfileId(cfg, a.resourceId), threadOf(a), a.draft, a.id);
    },
    // 刪除（09 §29）：跟設定頁同一個 remove
    'tasks.remove': (args) => {
      const a = argsOf(args);
      const t = tasks.remove(String(a.id ?? ''), checkedProfileId(cfg, a.resourceId));
      d.onTasksChanged();
      log.info('刪除任務');
      return { removed: t.id };
    },
    // 「新增 Skill」「修改 Skill」卡片按了「儲存」「儲存變更」（09 §21 決定 ③、UI-42）：新增的在那次回答的個人檔案啟用
    'skills.save': (args) => {
      const a = argsOf(args);
      return saveSkill(d, checkedProfileId(cfg, a.resourceId), a.draft, a.id);
    },
    // 對話中的 Skill（UI-42，技術驗證 108）：Mastra 的 Skill 清單沒有中文名稱，使用者講中文名稱時助理先查這裡。
    // 跟設定頁同一份（所有的，標出這個個人檔案有沒有啟用）
    'skills.list': (args) => {
      const on = new Set(cfg.skillsEnabled(checkedProfileId(cfg, argsOf(args).resourceId)));
      return d.skills.list().map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        instructions: s.instructions,
        enabled: on.has(s.id),
      }));
    },
    // 修改、刪除前拿那一筆：完整內容（修改卡帶入原本的）和刪除確認卡上指定它的任務那一句；沒有回 null
    'skills.get': (args) => {
      const a = argsOf(args);
      checkedProfileId(cfg, a.resourceId);
      const id = String(a.id ?? '');
      if (!d.skills.ids().includes(id)) return null;
      return { ...d.skills.get(id), id, usage: skillUsageText(d.tasks.usingSkill(id).map((t) => t.name)) };
    },
    // 刪除（UI-42）：跟設定頁同一個 deleteSkill
    'skills.remove': (args) => {
      const a = argsOf(args);
      checkedProfileId(cfg, a.resourceId);
      deleteSkill(d, String(a.id ?? ''));
      return { removed: a.id };
    },
    // MCP 的 OAuth（09 §13）：Agent 交來登入資料（Mastra 換到、更新 Token 時），Main 加密保存；不記內容
    'mcp.saveAuth': async (args) => {
      const a = argsOf(args);
      const sid = String(a.serverId ?? '');
      if (!d.mcp.isOAuth(sid)) throw new Error('找不到這個伺服器');
      const pid = checkedProfileId(cfg, a.profileId);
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
    // 移到資源回收筒：再檢查一次送出訊息那個個人檔案的助理的資料夾和授權資料夾（沒帶個人檔案不會退回目前的）
    'files.trash': async (args) => {
      const a = argsOf(args);
      const paths = Array.isArray(a.paths) ? a.paths.map(String) : [];
      const folders = cfg.fileRoots(checkedProfileId(cfg, a.resourceId));
      // 全部檢查過才開始刪：有一個不行就一個都不刪（全面檢查 02-9）
      const real = paths.map((p) => {
        const r = checkTrash(p, folders, d.userData);
        // 檢查不過：原因給模型看（跟 Main 其他檢查一樣用 UserError，日誌記成擋下來，不是失敗，全面檢查 02-27）
        if (!r.ok) throw new UserError(r.reason);
        return r.real;
      });
      for (const p of real) await d.trashItem(p);
      log.info('移到資源回收筒', { count: paths.length });
      return { trashed: paths.length };
    },
  };
}
