// 整合測試共用（真的 Mastra＋假 LLM 伺服器）：設定、送出的參數、佇列、等到條件成立。
// 每個測試檔只寫自己特別的部分；等不到就讓測試失敗，不默默往下跑；要停止的時機照事件，不照時間
import path from 'node:path';
import type { AgentChatSendArgs, ChatEvent, LlmConfig } from '@projecta/shared';
import { ChatQueue } from '../chat-queue.js';
import type { MastraService } from '../mastra-service.js';

/** 等到條件成立（可以是非同步的）；超過時間就丟錯（測試失敗，訊息說等的是什麼） */
export async function until(ok: () => unknown, what: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error(`等不到：${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** 假 LLM 伺服器的設定 */
export const fakeLlmConfig = (url: string, apiKey: string, over: Partial<LlmConfig> = {}): LlmConfig => ({
  kind: 'openai-compatible',
  providerName: '假伺服器',
  model: 'fake-model',
  url,
  apiKey,
  vision: false,
  reasoning: false,
  ...over,
});

/** 送出的參數：沒給的用預設；App 的資料（助理的資料夾、附件）都在 dataDir 裡 */
export const chatArgs = (
  llm: LlmConfig,
  dataDir: string,
  over: Partial<AgentChatSendArgs> = {},
): AgentChatSendArgs => ({
  text: '',
  resourceId: 'me',
  llm,
  maxSteps: 20,
  nickname: '',
  assistantName: '',
  folders: [],
  ownFolder: path.join(dataDir, 'files', '助理'),
  appDataDir: dataDir,
  ...over,
});

/** 暫停中的回答：跟 Main 一樣附上這個個人檔案的授權資料夾和 MCP（UI-33） */
export const suspendedRuns = (svc: MastraService, a: AgentChatSendArgs) =>
  svc.suspendedRuns(
    { profiles: { [a.resourceId]: { folders: a.folders, ownFolder: a.ownFolder, mcpServers: a.mcpServers ?? [] } } },
    a.appDataDir,
  );

/** 事件的簡稱（比對順序用） */
export const label = (e: ChatEvent) => (e.type === 'state' ? 'state:' + e.state : e.type);

/** 一個佇列（跟 Agent 一樣接 MastraService）：送出、等結束、回覆確認 */
export function chatQueue(svc: MastraService, base: () => AgentChatSendArgs) {
  const events: ChatEvent[] = [];
  const q = new ChatQueue<AgentChatSendArgs>((e) => events.push(e), {
    runner: svc.runner,
    resumer: svc.resumer,
    describe: (a) => ({ provider: a.llm.providerName, model: a.llm.model }),
    queued: svc.queued,
    dropped: svc.dropped,
  });
  const of = (runId: string) => events.filter((e) => e.runId === runId);
  /** 這個回答的確認卡 */
  const asks = (runId: string) =>
    of(runId).filter((e): e is Extract<ChatEvent, { type: 'approvalRequired' }> => e.type === 'approvalRequired');
  /** 等這個回答結束 */
  const finished = (runId: string) => until(() => of(runId).some((e) => e.type === 'finish'), '回答結束', 60_000);
  /** 送出一則、不等結束（例如等到確認卡就換一個 MastraService 接手，不留背景的等待，全面檢查 06-29） */
  const start = (text: string, over: Partial<AgentChatSendArgs> = {}) => q.send({ ...base(), text, ...over });
  /** 送出一則、等到結束，回傳這次的事件；stopWhen：收到符合的事件就按停止 */
  const send = async (text: string, over: Partial<AgentChatSendArgs> = {}, stopWhen?: (e: ChatEvent) => boolean) => {
    const r = start(text, over);
    if (stopWhen) {
      await until(() => of(r.runId).some(stopWhen), '要按停止的事件');
      q.stop(r.runId);
    }
    await finished(r.runId);
    return { ...r, ev: of(r.runId) };
  };
  /** 使用者回覆確認（09 §21）：接回暫停中的回答 */
  const respond = (toolCallId: string, decision: 'allow' | 'deny', content?: unknown) => {
    const run = q.parkedRuns().find((r) => r.toolCallId === toolCallId);
    return !!run && q.respond(run.runId, { decision, ...(content !== undefined ? { content } : {}) });
  };
  return { q, events, of, asks, finished, start, send, respond, suspended: () => suspendedRuns(svc, base()) };
}
