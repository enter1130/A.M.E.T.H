// Agent 向 Main 發請求（docs/03 §3.7）：例如移到資源回收筒只有 Main 能做（files.trash）
// 格式跟 Main → Agent 一樣；Main 只接受白名單裡的功能；逾時 10 秒
import { REQUEST_TIMEOUT_MS, type IpcMessage, type IpcReply } from '@projecta/shared';
import { Rejected } from '@projecta/tools';

/** 等 Main 回應逾時：工具的結果、確認卡上看得到 */
export const MAIN_TIMEOUT = 'App 沒有回應，請重試';

export interface MainBridge {
  request<T = unknown>(fn: string, args?: unknown, timeoutMs?: number): Promise<T>;
  /** 收到 Main 的回覆時呼叫 */
  onReply(reply: IpcReply): void;
}

export function createMainBridge(post: (m: IpcMessage) => void): MainBridge {
  // Agent 發出的請求 ID 用負數，跟 Main 發的分開
  let nextId = -1;
  const pending = new Map<
    number,
    { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }
  >();
  return {
    request<T>(fn: string, args?: unknown, timeoutMs = REQUEST_TIMEOUT_MS) {
      const id = nextId--;
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          // 等的是 App（Main），不是助理（全面檢查 05-5：原本跟畫面等助理同一句「助理沒有回應」）
          reject(new Error(MAIN_TIMEOUT));
        }, timeoutMs);
        pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
        post({ kind: 'req', id, fn, args });
      });
    },
    onReply(r) {
      const p = pending.get(r.id);
      if (!p) return;
      pending.delete(r.id);
      clearTimeout(p.timer);
      if (r.ok) p.resolve(r.result);
      else p.reject(r.error.code === 'rejected' ? new Rejected(r.error.message) : new Error(r.error.message));
    },
  };
}
