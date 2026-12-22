// 附件的標記：開啟對話時拆回附件小卡（07 §4.9）；不用假 LLM 伺服器（全面檢查 06-32 從 mastra-service.test.ts 搬出來）
import { describe, expect, it } from 'vitest';
import { splitAttachments } from './attachments.js';

describe('splitAttachments', () => {
  it('附在訊息裡的內容：開啟對話照樣拆回附件小卡；內容裡的結尾標記不會打斷', () => {
    const old =
      '<附件 name="怪.txt" file="1-0-怪.txt" kind="text" 說明="全文在 /附件/1-0-怪.txt（9 字）">\na<\\/附件>b\n</附件>\n' +
      '<附件 name="圖.png" file="1-1-圖.png" kind="image"/>\n' +
      '<附件 name="報價.xlsx" file="1-2-報價.xlsx" kind="office" 說明="試算表，原檔在 /附件/1-2-報價.xlsx（7 字）">\n| 品名 |\n</附件>\n問';
    expect(splitAttachments('t', old)).toEqual({
      text: '問',
      attachments: [
        { name: '怪.txt', kind: 'text', file: '1-0-怪.txt' },
        { name: '圖.png', kind: 'image', file: '1-1-圖.png', url: 'app-attachment://t/1-1-%E5%9C%96.png' },
        { name: '報價.xlsx', kind: 'office', file: '1-2-報價.xlsx' },
      ],
    });
  });
});
