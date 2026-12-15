// 問使用者（docs/07 §3.2、04 §5、09 §21）：都用 Mastra 原生的機制（技術驗證 66）
// 執行前的確認：Mastra 的 requireToolApproval（這裡的 gate 決定要不要問）＋ approveToolCall / declineToolCall。
//   要不要問：安全不問；需確認的看這個對話按過「一律允許」、任務的預先允許；危險每次都問。
//   等級和確認卡的標題從工具呼叫算出來（每種工具自己的 Describe），不另外存；App 重開後還原確認卡也是重新算
// 工具執行中的卡（新增 Skill、建立任務、MCP 驗證身分、填資料）：Mastra 的 suspend（tools 的 askUser），卡片的內容存在 suspendPayload
import type { ApprovalInput, ApprovalLevel, ApprovalLogin } from '@projecta/shared';
import { STOPPED_RESULT } from '@projecta/tools';
import type { Ask, CardRequest, Describe } from '@projecta/tools';

/** 確認卡要顯示的（事件「需要確認」、App 重開後找回來的暫停回答共用） */
interface ApprovalCard {
  toolName: string;
  args: unknown;
  reason: string;
  level: ApprovalLevel;
  login?: ApprovalLogin;
  input?: ApprovalInput;
}

/**
 * 工具執行中的卡：從 Mastra 存的 suspendPayload 取，沒有的用 Mastra 工具呼叫本身的名稱和參數。
 * 沒寫等級的（不是我們的 suspend）當成危險：每次都問、沒有「一律允許」
 */
export function approvalCard(payload: unknown, call: { toolName?: unknown; args?: unknown }): ApprovalCard {
  const p = (payload ?? {}) as Partial<CardRequest>;
  return {
    toolName: String(p.toolName ?? call.toolName ?? ''),
    args: p.args ?? call.args ?? {},
    reason: String(p.reason ?? ''),
    level: p.level ?? 'danger',
    // MCP 登入過期要重新驗證身分（技術驗證 40、UI-14）
    ...(p.login ? { login: p.login } : {}),
    // MCP 伺服器要你填資料（技術驗證 45）
    ...(p.input ? { input: p.input } : {}),
  };
}

/** 執行前確認的卡：等級和標題從工具呼叫算出來；算不出來的（工具已經不在）當成危險 */
export const askCard = (ask: Ask | undefined, call: { toolName?: unknown; args?: unknown }): ApprovalCard => ({
  toolName: String(call.toolName ?? ''),
  args: ask?.args ?? call.args ?? {},
  reason: ask?.reason ?? '',
  level: ask?.level ?? 'danger',
});

/** 好幾種工具的 Describe 合成一個：照順序問，第一個認得的算 */
export function describeWith(sources: readonly Describe[]): Describe {
  return async (toolName, args) => {
    for (const d of sources) {
      const ask = await d(toolName, args);
      if (ask) return ask;
    }
    return undefined;
  };
}

/**
 * Mastra 的 beforeToolCall：已經按了停止，同一步後面的工具 Mastra 還是會執行（技術驗證 66 之 11），在這裡擋（全部的工具同一個地方，含 Workspace 的），
 * 結果是「使用者已停止」
 */
export function toolGuard(signal: AbortSignal) {
  return () => (signal.aborted ? { proceed: false as const, output: STOPPED_RESULT } : undefined);
}

export class Confirmations {
  /** 這個對話按過「一律允許」的工具（Agent 重新啟動就清掉，等於重新詢問） */
  private readonly always = new Map<string, Set<string>>();

  /**
   * Mastra 的 requireToolApproval（函式）：這個工具呼叫要不要先問。
   * allow：任務預先允許的工具（只對需確認等級有用，09 §19 決定 ③）；MCP 工具用 Ask 的 allowKey 比對（09 §34）
   */
  gate(threadId: string, allow: readonly string[], describe: Describe) {
    return async ({ toolName, args }: { toolName: string; args: unknown }): Promise<boolean> => {
      const ask = await describe(toolName, args);
      if (!ask) return false;
      return !(
        ask.level === 'confirm' &&
        (this.always.get(threadId)?.has(toolName) || allow.includes(ask.allowKey ?? toolName))
      );
    };
  }

  /** 按了「一律允許」：這個對話之後同一個工具不再問 */
  remember(threadId: string, toolName: string): void {
    const set = this.always.get(threadId) ?? new Set<string>();
    set.add(toolName);
    this.always.set(threadId, set);
  }

  /** 刪除對話時清掉那個對話的「一律允許」 */
  forgetThread(threadId: string): void {
    this.always.delete(threadId);
  }
}
