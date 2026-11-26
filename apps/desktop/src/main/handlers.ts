// 畫面送來的請求怎麼處理（docs/03 §3.3）：Main 自己處理的留下，要交給 Agent 的附上設定（含 Key）再轉過去
import type {
  AgentChatSendArgs,
  ChatSendArgs,
  ChatSendResult,
  ModelChoice,
  ProfileUpdate,
  ProviderInput,
  ProviderTestResult,
} from '@projecta/shared';
import type { Logger } from '@projecta/shared/node';
import type { AgentHost } from './agent-host.js';
import { UserError, type ConfigStore } from './store/config.js';

export interface HandlerDeps {
  host: AgentHost;
  cfg: ConfigStore;
  log: Logger;
  /** 目前的對話改變時通知所有視窗（03 §7） */
  onCurrentThreadChanged: (threadId: string | null) => void;
}

type Handler = (args: unknown) => unknown;

const str = (v: unknown, what: string): string => {
  if (typeof v !== 'string' || !v.trim()) throw new UserError(`缺少${what}`);
  return v;
};

export function createHandlers({ host, cfg, log, onCurrentThreadChanged }: HandlerDeps): Record<string, Handler> {
  const resourceId = () => cfg.currentProfile().id;
  const setCurrent = (id: string | null) => {
    if (cfg.currentThread === id) return;
    cfg.setCurrentThread(id);
    onCurrentThreadChanged(id);
  };

  return {
    // ---- 對話 ----
    'chat.send': async (args) => {
      const a = args as ChatSendArgs;
      const text = typeof a?.text === 'string' ? a.text : '';
      if (!text.trim()) throw new UserError('訊息不能是空的');
      // Main 附上：選的模型和 Key（03 §4）、步數上限（03 §6）、稱呼（10 §6.5）；還沒設定 LLM 就在這裡擋下，不建立對話
      const llm = cfg.llmForChat();
      const profile = cfg.currentProfile();
      const req: AgentChatSendArgs = {
        ...(a.threadId ? { threadId: a.threadId } : {}),
        text,
        resourceId: profile.id,
        llm,
        maxSteps: cfg.getSettings().maxSteps,
        nickname: profile.nickname,
      };
      const r = (await host.request('chat.send', req)) as ChatSendResult;
      // 新對話的第一則：Main 把新的對話 ID 設成目前的對話（03 §7）
      if (!a.threadId) setCurrent(r.threadId);
      return r;
    },
    'chat.stop': (args) => host.request('chat.stop', args),

    // ---- 對話紀錄 ----
    'threads.list': () => host.request('threads.list', { resourceId: resourceId() }),
    'threads.get': (threadId) =>
      host.request('threads.get', { resourceId: resourceId(), threadId: str(threadId, '對話') }),
    'threads.delete': async (threadId) => {
      const id = str(threadId, '對話');
      await host.request('threads.delete', { resourceId: resourceId(), threadId: id });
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
    'threads.getCurrent': () => cfg.currentThread,
    'threads.setCurrent': (threadId) => setCurrent(typeof threadId === 'string' && threadId ? threadId : null),

    // ---- LLM 提供者（06）：Main 保管；測試連線和清單交給 Agent ----
    'providers.list': () => cfg.listProviders(),
    'providers.save': (input) => {
      const id = cfg.saveProvider(input as ProviderInput);
      log.info('儲存 LLM 提供者', { kind: (input as ProviderInput).kind });
      return id;
    },
    'providers.delete': (id) => {
      cfg.deleteProvider(str(id, '提供者'));
      log.info('刪除 LLM 提供者');
    },
    'providers.setApiKey': (args) => {
      const a = args as { providerId?: string; key?: string };
      cfg.setApiKey(str(a?.providerId, '提供者'), String(a?.key ?? ''));
      log.info('更新 API Key'); // 不記 Key
    },
    'providers.setModel': (choice) => cfg.setModel(choice as ModelChoice),
    'providers.test': async (id) => {
      const pid = str(id, '提供者');
      const r = (await host.request('providers.test', { llm: cfg.llmForProvider(pid) })) as ProviderTestResult;
      cfg.setServerModels(pid, r.models);
      return r;
    },
    'providers.catalog': () => host.request('providers.catalog'),

    // ---- 個人檔案（第 2 階段只有「我的」） ----
    'profiles.getCurrent': () => cfg.currentProfile(),
    'profiles.update': (u) => cfg.updateProfile(u as ProfileUpdate),

    // ---- 一般設定 ----
    'app.getSettings': () => cfg.getSettings(),
    'app.finishOnboarding': () => cfg.finishOnboarding(),
  };
}
