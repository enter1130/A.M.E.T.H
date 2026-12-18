// MCP 伺服器要你填資料（技術驗證 45）：表單 → 欄位、回覆 → 答案
import { describe, expect, it } from 'vitest';
import { answerOf, formOf } from './elicit.js';

const GMAIL = {
  mode: 'form',
  message: 'Allow the agent to send an email to boss@example.com?',
  requestedSchema: {
    type: 'object',
    properties: {
      choice: {
        type: 'string',
        title: 'Choice',
        oneOf: [
          { const: 'ALLOW_ONCE', title: 'Allow once' },
          { const: 'DENY_ONCE', title: "Don't allow" },
        ],
      },
    },
    required: ['choice'],
  },
};

describe('formOf：伺服器的表單 → 確認卡的欄位', () => {
  it('Google 的確認（oneOf 單選）', () => {
    expect(formOf(GMAIL)).toEqual({
      message: 'Allow the agent to send an email to boss@example.com?',
      fields: [
        {
          key: 'choice',
          type: 'string',
          title: 'Choice',
          required: true,
          options: [
            { value: 'ALLOW_ONCE', label: 'Allow once' },
            { value: 'DENY_ONCE', label: "Don't allow" },
          ],
        },
      ],
    });
  });

  it('文字、數字、是否、enum（舊的 enumNames）；沒寫 mode 當成表單；沒有 title 用 key', () => {
    const f = formOf({
      message: 'm',
      requestedSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1, maxLength: 20, format: 'email', default: 'a@b.c' },
          n: { type: 'integer', minimum: 1, maximum: 9, title: '數量' },
          ok: { type: 'boolean', default: true, description: '要不要' },
          size: { type: 'string', enum: ['s', 'l'], enumNames: ['小', '大'] },
        },
      },
    });
    expect(f?.fields).toEqual([
      {
        key: 'name',
        type: 'string',
        title: 'name',
        required: false,
        default: 'a@b.c',
        minLength: 1,
        maxLength: 20,
        format: 'email',
      },
      { key: 'n', type: 'integer', title: '數量', required: false, minimum: 1, maximum: 9 },
      { key: 'ok', type: 'boolean', title: 'ok', required: false, description: '要不要', default: true },
      {
        key: 'size',
        type: 'string',
        title: 'size',
        required: false,
        options: [
          { value: 's', label: '小' },
          { value: 'l', label: '大' },
        ],
      },
    ]);
  });

  it('不支援的：網址模式、多選（array）、不認得的型別、沒有 properties → null', () => {
    expect(formOf({ mode: 'url', message: 'm', url: 'https://x', elicitationId: '1' })).toBeNull();
    expect(
      formOf({ message: 'm', requestedSchema: { type: 'object', properties: { a: { type: 'array', items: {} } } } }),
    ).toBeNull();
    expect(
      formOf({ message: 'm', requestedSchema: { type: 'object', properties: { a: { type: 'object' } } } }),
    ).toBeNull();
    expect(formOf({ message: 'm' })).toBeNull();
    expect(formOf(null)).toBeNull();
  });
});

describe('answerOf：使用者的回覆 → 給伺服器的答案', () => {
  const fields = formOf({
    message: 'm',
    requestedSchema: {
      type: 'object',
      properties: {
        choice: { type: 'string', enum: ['A', 'B'] },
        n: { type: 'integer', minimum: 1, maximum: 9 },
        note: { type: 'string', maxLength: 5 },
        ok: { type: 'boolean' },
      },
      required: ['choice', 'n'],
    },
  })!.fields;

  it('允許：只送表單裡的欄位、照型別轉（數字字串 → 數字），沒填的選填欄位不送', () => {
    expect(answerOf({ decision: 'allow', content: { choice: 'A', n: '3', extra: 'x', ok: false } }, fields)).toEqual({
      action: 'accept',
      content: { choice: 'A', n: 3, ok: false },
    });
  });

  it('必填沒填、選項以外、超出範圍、不是整數、太長 → 拒絕（不送一半的資料）', () => {
    for (const content of [
      { n: 3 },
      { choice: 'C', n: 3 },
      { choice: 'A', n: 10 },
      { choice: 'A', n: 1.5 },
      { choice: 'A', n: 3, note: '123456' },
      { choice: 'A', n: 3, ok: 'yes' },
    ])
      expect(answerOf({ decision: 'allow', content }, fields)).toEqual({ action: 'decline' });
  });

  it('只有允許才是接受：拒絕、等的時候按停止都是 decline（「一律允許」接回前已經轉成允許，這張卡沒有）', () => {
    for (const decision of ['deny', 'stopped', 'allowAlways'] as const)
      expect(answerOf({ decision, content: { choice: 'B', n: 1 } }, fields)).toEqual({ action: 'decline' });
    expect(answerOf({ decision: 'allow', content: { choice: 'B', n: 1 } }, fields)).toEqual({
      action: 'accept',
      content: { choice: 'B', n: 1 },
    });
  });
});
