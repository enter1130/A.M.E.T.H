// Agent 向 Main 發請求（03 §3.7）：Main 擋下來的（rejected）和其他的錯分得出來
import { describe, expect, it } from 'vitest';
import type { IpcMessage } from '@projecta/shared';
import { UserError } from '@projecta/shared';
import { createMainBridge, MAIN_TIMEOUT } from './main-bridge.js';

describe('createMainBridge', () => {
  it('回覆成功給結果；Main 擋下來的是 UserError（訊息是原因），其他的錯是一般的 Error', async () => {
    const posted: IpcMessage[] = [];
    const b = createMainBridge((m) => posted.push(m));
    const idOf = (i: number) => (posted[i] as { id: number }).id;
    const ok = b.request('tasks.save', { draft: {} });
    b.onReply({ kind: 'res', id: idOf(0), ok: true, result: 'task-1' });
    expect(await ok).toBe('task-1');
    const no = b.request('tasks.save', { draft: {} });
    b.onReply({ kind: 'res', id: idOf(1), ok: false, error: { code: 'rejected', message: '這個時間已經過了' } });
    const e1 = await no.catch((e: unknown) => e);
    expect(e1).toBeInstanceOf(UserError);
    expect((e1 as Error).message).toBe('這個時間已經過了');
    const bad = b.request('tasks.save', { draft: {} });
    b.onReply({ kind: 'res', id: idOf(2), ok: false, error: { code: 'failed', message: '處理時發生錯誤' } });
    const e2 = await bad.catch((e: unknown) => e);
    expect(e2).not.toBeInstanceOf(UserError);
    expect((e2 as Error).message).toBe('處理時發生錯誤');
  });

  it('等 Main 逾時：說 App 沒有回應（不是助理，全面檢查 05-5）', async () => {
    const b = createMainBridge(() => {});
    await expect(b.request('tasks.save', {}, 10)).rejects.toThrow(MAIN_TIMEOUT);
  });
});
