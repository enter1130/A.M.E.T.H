// MCP 工具結果（MCP 標準的 { content: [...] }）怎麼讀：Agent（給模型、存圖片、給畫面）和畫面都用這一份

/** MCP 結果裡的一項：text、image、audio、resource…（image、audio 的 data 是 base64） */
export interface McpItem {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  [k: string]: unknown;
}

/** 一張圖片：base64 和格式（MCP 的圖片、縮過的圖、送給模型的圖都是這個樣子） */
export interface Base64Image {
  data: string;
  mediaType: string;
}

/** 給模型的一項（AI SDK 的 content 輸出：文字或媒體） */
export interface McpModelItem {
  type: string;
  text?: string;
  data?: string;
  mediaType?: string;
}

/** 其他種類（resource…）說明最多幾個字 */
const OTHER_ITEM_MAX = 2_000;

/** 太長的文字只留前面，加一句說明原本多長（送給模型的工具結果都用這一句） */
export const cutText = (s: string, max: number) =>
  s.length > max
    ? `${s.slice(0, max)}\n（內容已截斷：原本 ${s.length.toLocaleString()} 字，只附上前 ${max.toLocaleString()} 字）`
    : s;

/** 是 MCP 結果就回傳它的 content（每一項都要有 type），不是回 null */
export function mcpContent(v: unknown): McpItem[] | null {
  const c = (v as { content?: unknown } | null)?.content;
  return Array.isArray(c) && c.every((i) => i && typeof i === 'object' && typeof (i as McpItem).type === 'string')
    ? (c as McpItem[])
    : null;
}

/** 圖片和聲音沒給格式時的預設（跟 Mastra 的 convertMcpContentToolResultOutput 一樣） */
const mediaTypeOf = (i: McpItem) => String(i.mimeType ?? (i.type === 'image' ? 'image/png' : 'audio/wav'));

/** MCP 結果裡的圖片（例如 mcp-mermaid 畫的圖、截圖）；沒有 data 的（畫面拿到的）不算 */
export function mcpImages(v: unknown): Base64Image[] {
  return (mcpContent(v) ?? []).flatMap((i) =>
    i.type === 'image' && typeof i.data === 'string' ? [{ data: i.data, mediaType: mediaTypeOf(i) }] : [],
  );
}

/**
 * 一項給模型的樣子：文字照原樣；圖片、聲音是媒體（給了縮過的圖就用縮過的）；
 * 其他種類不送內容本身（data、blob），只說明有什麼
 */
export function mcpItemToModel(i: McpItem, shrunk?: Base64Image): McpModelItem {
  if (i.type === 'text') return { type: 'text', text: String(i.text ?? '') };
  if (shrunk) return { type: 'media', ...shrunk };
  if ((i.type === 'image' || i.type === 'audio') && typeof i.data === 'string')
    return { type: 'media', data: i.data, mediaType: mediaTypeOf(i) };
  const { data: _d, blob: _b, ...rest } = i;
  return { type: 'text', text: cutText(JSON.stringify(rest), OTHER_ITEM_MAX) };
}
