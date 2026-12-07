// 打招呼第二行的測試（10 §6.5）
import { describe, expect, it } from 'vitest';
import { helloLine } from './hello';

describe('打招呼的第二行', () => {
  it('沒授權資料夾：不提找檔案、整理資料夾', () => {
    const t = helloLine({ folders: 0, mcpNames: [] });
    expect(t).toBe('我可以回答問題、讀你拖進來的 PDF 和文件、幫你整理重點，也可以在指定的時間提醒你。');
    expect(t).not.toContain('找檔案');
  });

  it('有授權資料夾：提找檔案、整理資料夾', () => {
    expect(helloLine({ folders: 2, mcpNames: [] })).toBe(
      '我可以幫你找檔案、讀報價單和 PDF、整理資料夾，也可以在指定的時間提醒你。',
    );
  });

  it('有 MCP：列名稱，最多 2 個', () => {
    expect(helloLine({ folders: 1, mcpNames: ['GitHub'] })).toContain('，還能用 GitHub，');
    expect(helloLine({ folders: 0, mcpNames: ['GitHub', 'Notion', 'playwright'] })).toContain(
      '，還能用 GitHub、Notion 等 3 個工具，',
    );
  });
});
