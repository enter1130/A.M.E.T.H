import { describe, expect, it } from 'vitest';
import { BALL_SKIN_PHRASE, isBallSkinPhrase } from './models.js';

// 彩蛋（09 §22）：整句只有「阿列夫一」才切換角色，其他都照常送給助理
describe('isBallSkinPhrase', () => {
  it('整句剛好是那句話（前後空白不算）', () => {
    expect(isBallSkinPhrase(BALL_SKIN_PHRASE)).toBe(true);
    expect(isBallSkinPhrase('  阿列夫一\n')).toBe(true);
  });

  it('句子裡只是提到，或多了別的字：照常送出', () => {
    expect(isBallSkinPhrase('阿列夫一是什麼')).toBe(false);
    expect(isBallSkinPhrase('阿列夫一！')).toBe(false);
    expect(isBallSkinPhrase('阿列夫')).toBe(false);
    expect(isBallSkinPhrase('')).toBe(false);
  });

  it('帶了附件、Skill 或任務：照常送出', () => {
    expect(isBallSkinPhrase('阿列夫一', { attachments: 1 })).toBe(false);
    expect(isBallSkinPhrase('阿列夫一', { skill: 'summarize' })).toBe(false);
    expect(isBallSkinPhrase('阿列夫一', { task: 't1' })).toBe(false);
    expect(isBallSkinPhrase('阿列夫一', { attachments: 0 })).toBe(true);
  });
});
