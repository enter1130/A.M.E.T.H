import { describe, expect, it } from 'vitest';
import { UserError } from '@projecta/shared';
import { createRouter, NO_REPLY } from './router.js';

describe('router', () => {
  const route = createRouter({
    ok: () => 1,
    bad: () => {
      throw new Error('壞了');
    },
    silent: () => NO_REPLY,
    user: () => {
      throw new UserError('標題不能空白');
    },
  });
  it('回覆帶同一個 id', async () => {
    expect(await route({ kind: 'req', id: 7, fn: 'ok' })).toEqual({ kind: 'res', id: 7, ok: true, result: 1 });
  });
  it('處理時出錯', async () => {
    expect(await route({ kind: 'req', id: 8, fn: 'bad' })).toMatchObject({
      ok: false,
      error: { code: 'failed', message: '壞了' },
    });
  });
  it('使用者看得懂的（UserError）回 rejected', async () => {
    expect(await route({ kind: 'req', id: 11, fn: 'user' })).toMatchObject({
      ok: false,
      error: { code: 'rejected', message: '標題不能空白' },
    });
  });
  it('沒有這個功能', async () => {
    expect(await route({ kind: 'req', id: 9, fn: 'nope' })).toMatchObject({
      ok: false,
      error: { code: 'unknownFunction' },
    });
  });
  it('NO_REPLY 不回覆', async () => {
    expect(await route({ kind: 'req', id: 10, fn: 'silent' })).toBeNull();
  });
});
