import { describe, expect, it } from 'vitest';
import type { InputField } from './events.js';
import { readField } from './input-field.js';

const f = (over: Partial<InputField>): InputField => ({
  key: 'k',
  title: 'K',
  type: 'string',
  required: true,
  ...over,
});

describe('readField：填的值合不合伺服器給的條件', () => {
  it('沒填、只打空白：empty（必填不必填由用的地方決定）', () => {
    for (const v of [undefined, null, '', '  ']) expect(readField(f({}), v)).toEqual({ empty: true });
  });

  it('數字：照型別轉；不是數字、不是整數、超出範圍各有一句原因', () => {
    const n = f({ type: 'integer', minimum: 1, maximum: 10 });
    expect(readField(n, '3')).toEqual({ value: 3 });
    expect(readField(n, 10)).toEqual({ value: 10 });
    expect(readField(n, 'abc')).toEqual({ problem: '要填數字' });
    expect(readField(n, '2.5')).toEqual({ problem: '要填整數' });
    expect(readField(n, '20')).toEqual({ problem: '要在 1～10 之間' });
    expect(readField(f({ type: 'number', minimum: 1 }), '0.5')).toEqual({ problem: '不能少於 1' });
    expect(readField(f({ type: 'number', maximum: 8 }), '9')).toEqual({ problem: '不能超過 8' });
    expect(readField(f({ type: 'number' }), '2.5')).toEqual({ value: 2.5 });
  });

  it('文字：長度、選項', () => {
    expect(readField(f({ minLength: 2, maxLength: 4 }), 'abc')).toEqual({ value: 'abc' });
    expect(readField(f({ minLength: 2, maxLength: 4 }), 'a')).toEqual({ problem: '要在 2～4 個字之間' });
    expect(readField(f({ minLength: 2 }), 'a')).toEqual({ problem: '不能少於 2 個字' });
    expect(readField(f({ maxLength: 4 }), 'abcde')).toEqual({ problem: '不能超過 4 個字' });
    const pick = f({ options: [{ value: 'A', label: '甲' }] });
    expect(readField(pick, 'A')).toEqual({ value: 'A' });
    expect(readField(pick, 'Z')).toEqual({ problem: '請從選項裡選' });
  });

  it('是否：只收 true / false', () => {
    expect(readField(f({ type: 'boolean' }), false)).toEqual({ value: false });
    expect(readField(f({ type: 'boolean' }), 'yes')).toEqual({ problem: '要選是或否' });
  });
});
