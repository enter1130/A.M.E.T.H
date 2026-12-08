import { describe, expect, it } from 'vitest';
import { IMAGE_DATA_MAX, MCP_TEXT_MAX, OTHER_RESULT_MAX, shapeToolResults } from './tool-output.js';

// 2026-11-27：windows-mcp 的 Snapshot（use_vision）回傳約 8 千字＋一張 711 KB 的截圖，整包約 98 萬字被塞進請求，伺服器回 400
type P = Parameters<typeof shapeToolResults>[0];
const call = (id: string) => ({
  role: 'assistant' as const,
  content: [{ type: 'tool-call' as const, toolCallId: id, toolName: 'win_Snapshot', input: {} }],
});
const result = (id: string, value: unknown, type = 'json') => ({
  role: 'tool' as const,
  content: [{ type: 'tool-result' as const, toolCallId: id, toolName: 'win_Snapshot', output: { type, value } }],
});
const snap = (text: string, image?: string) => ({
  content: [{ type: 'text', text }, ...(image ? [{ type: 'image', data: image, mimeType: 'image/png' }] : [])],
  structuredContent: { result: text },
});
const output = (p: P, i: number) => (p[i]!.content as { output: { type: string; value: string } }[])[0]!.output;
const user = (t: string) => ({ role: 'user' as const, content: [{ type: 'text' as const, text: t }] });

describe('工具結果送給模型前整理（tool-output.ts）', () => {
  it('MCP 結果只送文字，不送 structuredContent；截圖在看圖片關掉時不送，告訴模型看不到', () => {
    const p = [user('看畫面'), call('a'), result('a', snap('按鈕：確定', 'QUJD'))] as P;
    const out = shapeToolResults(p, { vision: false });
    expect(out).toHaveLength(3);
    expect(output(out, 2)).toEqual({
      type: 'text',
      value: '按鈕：確定\n（這個工具附了 1 張圖片，目前的模型沒有開啟看圖片，所以看不到）',
    });
    expect(JSON.stringify(out)).not.toContain('QUJD');
  });

  it('看圖片打開：最近一次的截圖用下一則使用者訊息附上；更早的省略', () => {
    const p = [user('看'), call('a'), result('a', snap('舊', 'T0xE')), call('b'), result('b', snap('新', 'TkVX'))] as P;
    const out = shapeToolResults(p, { vision: true });
    expect(output(out, 2).value).toContain('之前附的 1 張圖片已省略');
    expect(JSON.stringify(out.slice(0, 3))).not.toContain('T0xE');
    expect(output(out, 4).value).toContain('放在下一則訊息');
    expect(out[5]).toMatchObject({
      role: 'user',
      content: [{ type: 'text' }, { type: 'file', data: 'TkVX', mediaType: 'image/png' }],
    });
  });

  it('前幾輪的圖片不附：使用者又問了一句之後，上一輪的截圖省略（不會被當成使用者剛附的圖，2026-12-07）', () => {
    const p = [user('截圖'), call('a'), result('a', snap('舊', 'T0xE')), user('圖片有什麼？')] as P;
    const out = shapeToolResults(p, { vision: true });
    expect(out).toHaveLength(4);
    expect(output(out, 2).value).toContain('之前附的 1 張圖片已省略');
    expect(JSON.stringify(out)).not.toContain('T0xE');
  });

  it('MCP 文字超過 2 萬字截斷，並說原本多長', () => {
    const out = shapeToolResults([call('a'), result('a', snap('x'.repeat(30_327)))] as P, { vision: false });
    const v = output(out, 1).value;
    expect(v.startsWith('x'.repeat(MCP_TEXT_MAX))).toBe(true);
    expect(v).toContain('原本 30,327 字');
    expect(v.length).toBeLessThan(MCP_TEXT_MAX + 100);
  });

  it('截圖太大就不送，說明原因', () => {
    const big = 'A'.repeat(IMAGE_DATA_MAX + 1);
    const out = shapeToolResults([call('a'), result('a', snap('畫面', big))] as P, { vision: true });
    expect(out).toHaveLength(2);
    expect(output(out, 1).value).toContain('太大，沒有送出');
  });

  it('MCP 回報錯誤：送成錯誤文字', () => {
    const out = shapeToolResults(
      [call('a'), result('a', { content: [{ type: 'text', text: '失敗' }], isError: true })] as P,
      {
        vision: false,
      },
    );
    expect(output(out, 1)).toEqual({ type: 'error-text', value: '失敗' });
  });

  it('App 內建工具的結果：沒超過 4 萬字原樣不動（讀文件、Skill 一次最多 3 萬字），超過才截斷', () => {
    const small = [call('a'), result('a', { text: 'y'.repeat(30_000) })] as P;
    expect(shapeToolResults(small, { vision: false })).toEqual(small);
    const out = shapeToolResults([call('a'), result('a', 'z'.repeat(50_000), 'text')] as P, { vision: false });
    expect(output(out, 1).value).toContain(`只附上前 ${OTHER_RESULT_MAX.toLocaleString()} 字`);
  });
});
