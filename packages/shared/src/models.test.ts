import { describe, expect, it } from 'vitest';
import { ballPhraseCandidate, ballPhraseHash } from './models.js';

// 暗號（09 §22）：輸入框先篩（整句、短、沒有附件／Skill／任務），再交給 Main 比對雜湊；其他都照常送給助理
describe('ballPhraseCandidate', () => {
  it('去掉前後空白後 1～24 個字才可能是暗號', () => {
    expect(ballPhraseCandidate('  阿列夫一\n')).toBe('阿列夫一');
    expect(ballPhraseCandidate('A.B.C.')).toBe('A.B.C.');
    expect(ballPhraseCandidate('')).toBeNull();
    expect(ballPhraseCandidate('   ')).toBeNull();
    expect(ballPhraseCandidate('x'.repeat(24))).toBe('x'.repeat(24));
    expect(ballPhraseCandidate('x'.repeat(25))).toBeNull();
  });

  it('帶了附件、Skill 或任務：照常送出', () => {
    expect(ballPhraseCandidate('阿列夫一', { attachments: 1 })).toBeNull();
    expect(ballPhraseCandidate('阿列夫一', { skill: 'summarize' })).toBeNull();
    expect(ballPhraseCandidate('阿列夫一', { task: 't1' })).toBeNull();
    expect(ballPhraseCandidate('阿列夫一', { attachments: 0 })).toBe('阿列夫一');
  });
});

describe('ballPhraseHash', () => {
  it('SHA-256（前面加 ameth-ball:），小寫十六進位', async () => {
    expect(await ballPhraseHash('阿列夫一')).toBe('3ac6476fbc7c28a3197e6d00edd95280b39a5f3bee6229767349a4dec1eb6205');
    expect(await ballPhraseHash('阿列夫一 ')).not.toBe(await ballPhraseHash('阿列夫一'));
  });
});
