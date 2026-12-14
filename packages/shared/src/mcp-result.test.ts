// MCP 工具結果怎麼讀（Agent 和畫面共用的一份）
import { describe, expect, it } from 'vitest';
import { mcpContent, mcpImages, mcpItemToModel } from './mcp-result.js';

describe('MCP 工具結果', () => {
  it('不是 MCP 結果（不是陣列、有一項沒有 type）回 null', () => {
    expect(mcpContent('text')).toBeNull();
    expect(mcpContent(null)).toBeNull();
    expect(mcpContent({ content: 'x' })).toBeNull();
    expect(mcpContent({ content: [{ type: 'text', text: 'a' }, { text: 'b' }] })).toBeNull();
    expect(mcpContent({ content: [] })).toEqual([]);
  });

  it('圖片：拿出 data 和格式；沒給格式當 PNG；沒有 data（畫面拿到的）不算', () => {
    const r = {
      content: [
        { type: 'text', text: '畫好了' },
        { type: 'image', data: 'AAAA', mimeType: 'image/jpeg' },
        { type: 'image', data: 'BBBB' },
        { type: 'image', mimeType: 'image/png' },
      ],
    };
    expect(mcpImages(r)).toEqual([
      { data: 'AAAA', mediaType: 'image/jpeg' },
      { data: 'BBBB', mediaType: 'image/png' },
    ]);
    expect(mcpImages({ content: [{ type: 'text', text: 'x' }] })).toEqual([]);
    expect(mcpImages('text')).toEqual([]);
  });

  it('給模型：文字照原樣、圖片和聲音是媒體、縮過的用縮過的、其他種類不帶 data 和 blob', () => {
    expect(mcpItemToModel({ type: 'text', text: 'a' })).toEqual({ type: 'text', text: 'a' });
    expect(mcpItemToModel({ type: 'image', data: 'AAAA' })).toEqual({
      type: 'media',
      data: 'AAAA',
      mediaType: 'image/png',
    });
    expect(mcpItemToModel({ type: 'audio', data: 'CCCC' })).toEqual({
      type: 'media',
      data: 'CCCC',
      mediaType: 'audio/wav',
    });
    expect(mcpItemToModel({ type: 'image', data: 'AAAA' }, { data: 'aa', mediaType: 'image/jpeg' })).toEqual({
      type: 'media',
      data: 'aa',
      mediaType: 'image/jpeg',
    });
    const res = mcpItemToModel({ type: 'resource', resource: { uri: 'file:///a.pdf' }, blob: 'QkxPQg==', data: 'x' });
    expect(res).toEqual({
      type: 'text',
      text: JSON.stringify({ type: 'resource', resource: { uri: 'file:///a.pdf' } }),
    });
  });

  it('其他種類的說明太長：只留 2,000 字並說明原本多長', () => {
    const r = mcpItemToModel({ type: 'resource', note: 'x'.repeat(3_000) });
    expect(r.text).toMatch(/^\{"type":"resource","note":"x+\n（內容已截斷：原本 3,0\d\d 字，只附上前 2,000 字）$/);
  });
});
