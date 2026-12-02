import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BALL_SKIN_PHRASE, ballSkinOfPhrase } from './models.js';

// 彩蛋（09 §22）：整句剛好是某個角色的那句話才切換角色，其他都照常送給助理
describe('ballSkinOfPhrase', () => {
  it('整句剛好是那句話（前後空白不算）', async () => {
    expect(await ballSkinOfPhrase(BALL_SKIN_PHRASE)).toBe('xiaoai');
    expect(await ballSkinOfPhrase('  阿列夫一\n')).toBe('xiaoai');
  });

  it('句子裡只是提到，或多了別的字：照常送出', async () => {
    expect(await ballSkinOfPhrase('阿列夫一是什麼')).toBeNull();
    expect(await ballSkinOfPhrase('阿列夫一！')).toBeNull();
    expect(await ballSkinOfPhrase('阿列夫')).toBeNull();
    expect(await ballSkinOfPhrase('')).toBeNull();
    expect(await ballSkinOfPhrase('你好')).toBeNull();
    expect(await ballSkinOfPhrase('x'.repeat(200))).toBeNull();
  });

  it('帶了附件、Skill 或任務：照常送出', async () => {
    expect(await ballSkinOfPhrase('阿列夫一', { attachments: 1 })).toBeNull();
    expect(await ballSkinOfPhrase('阿列夫一', { skill: 'summarize' })).toBeNull();
    expect(await ballSkinOfPhrase('阿列夫一', { task: 't1' })).toBeNull();
    expect(await ballSkinOfPhrase('阿列夫一', { attachments: 0 })).toBe('xiaoai');
  });

  // 其他造型的那句話只存雜湊，原文不進 git：放在 docs/private/ball-phrases.json（{ "halo": "…", "halo-alt": "…" }），沒有就跳過
  const privateFile = new URL('../../../docs/private/ball-phrases.json', import.meta.url);
  it.skipIf(!fs.existsSync(privateFile))('其他造型的那句話（原文在私人檔案）', async () => {
    const phrases = JSON.parse(fs.readFileSync(privateFile, 'utf8')) as Record<string, string>;
    expect(Object.keys(phrases).sort()).toEqual(['halo', 'halo-alt']);
    for (const [skin, phrase] of Object.entries(phrases)) {
      expect(await ballSkinOfPhrase(phrase)).toBe(skin);
      expect(await ballSkinOfPhrase(` ${phrase}\n`)).toBe(skin);
      expect(await ballSkinOfPhrase(phrase + '！')).toBeNull();
      expect(await ballSkinOfPhrase(phrase, { attachments: 1 })).toBeNull();
    }
  });
});
