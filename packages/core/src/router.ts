// 處理 Main 送來的請求：依功能名稱找到處理函式，回傳回覆（docs/03 §3.2）
import type { IpcReply, IpcRequest } from '@projecta/shared';
import { errText } from '@projecta/shared';

/** 處理函式回傳 NO_REPLY 時不回覆（只有測試「逾時」時用） */
export const NO_REPLY = Symbol('no-reply');
export type Handler = (args: unknown) => unknown | Promise<unknown>;

export function createRouter(handlers: Record<string, Handler>) {
  return async function handle(req: IpcRequest): Promise<IpcReply | null> {
    const h = handlers[req.fn];
    if (!h)
      return {
        kind: 'res',
        id: req.id,
        ok: false,
        error: { code: 'unknownFunction', message: `沒有這個功能：${req.fn}` },
      };
    try {
      const result = await h(req.args);
      if (result === NO_REPLY) return null;
      return { kind: 'res', id: req.id, ok: true, result };
    } catch (err) {
      return {
        kind: 'res',
        id: req.id,
        ok: false,
        error: { code: 'failed', message: errText(err) },
      };
    }
  };
}
