import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { ballPhraseCandidate, ballPhraseHash } from './models.js';

// 懸浮球造型的出現條件（09 §22）：輸入框先篩（整句、短、沒有附件／Skill／任務），再交給 Main 比對雜湊；其他都照常送給助理。
// 這裡不放任何真正的條件（原文只在本機的 docs/private/ball-phrases.json）
describe('ballPhraseCandidate', () => {
  it('去掉前後空白後 1～24 個字才可能是', () => {
    expect(ballPhraseCandidate('  測試用的一句\n')).toBe('測試用的一句');
    expect(ballPhraseCandidate('A.B.C.')).toBe('A.B.C.');
    expect(ballPhraseCandidate('')).toBeNull();
    expect(ballPhraseCandidate('   ')).toBeNull();
    expect(ballPhraseCandidate('x'.repeat(24))).toBe('x'.repeat(24));
    expect(ballPhraseCandidate('x'.repeat(25))).toBeNull();
  });

  it('帶了附件、Skill 或任務：照常送出', () => {
    expect(ballPhraseCandidate('測試用的一句', { attachments: 1 })).toBeNull();
    expect(ballPhraseCandidate('測試用的一句', { skill: 'summarize' })).toBeNull();
    expect(ballPhraseCandidate('測試用的一句', { task: 't1' })).toBeNull();
    expect(ballPhraseCandidate('測試用的一句', { attachments: 0 })).toBe('測試用的一句');
  });
});

describe('ballPhraseHash', () => {
  it('SHA-256（前面加 ameth-ball:），小寫十六進位；跟 scripts/skin-hash.mjs 算的一樣', async () => {
    const expected = createHash('sha256').update('ameth-ball:測試用的一句').digest('hex');
    expect(await ballPhraseHash('測試用的一句')).toBe(expected);
    expect(await ballPhraseHash('測試用的一句 ')).not.toBe(expected);
  });

  it('不分大小寫、全形半形（雜湊前 NFKC＋小寫）', async () => {
    const expected = createHash('sha256').update('ameth-ball:abc-測試').digest('hex');
    for (const t of ['abc-測試', 'ABC-測試', 'Abc-測試', 'ＡＢＣ－測試'])
      expect(await ballPhraseHash(t)).toBe(expected);
    expect(await ballPhraseHash('abd-測試')).not.toBe(expected);
  });
});
