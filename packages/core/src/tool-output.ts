// 工具結果送給模型之前先整理（2026-11-27，使用者用 windows-mcp 的 Snapshot 後對話整個壞掉）：
// - Mastra 把工具回傳的整包物件轉成文字放進請求；MCP 的截圖是 base64，一張就幾十萬字，超過模型能處理的長度，
//   伺服器回 400，而且這段留在對話紀錄裡，之後每一題都失敗
// - 畫面上的截斷（translate.ts 的 5,000 字）只影響顯示，送給模型的不受限制
// 這裡在每次呼叫模型前處理整個請求（包含舊的對話紀錄），所以已經壞掉的對話也會恢復；資料庫裡的原始紀錄不動
import type { LanguageModelMiddleware } from 'ai';
import { ATTACHMENT_MAX_IMAGE_BYTES } from '@projecta/shared';

type Prompt = Parameters<NonNullable<LanguageModelMiddleware['transformParams']>>[0]['params']['prompt'];
type Message = Prompt[number];

/** MCP 工具結果的文字最多送幾個字 */
export const MCP_TEXT_MAX = 20_000;
/**
 * 其他工具結果（App 內建的）的上限，保險用：讀文件一次最多回傳 30,000 字（DOCUMENT_CHARS_PER_CALL，一頁太長也切在這裡）、
 * Skill 的做法和參考檔每份最多 30,000 字（SKILL_LIMITS），加上欄位名稱都在這之內，正常不會被截
 */
export const OTHER_RESULT_MAX = 40_000;
/**
 * 一張圖片最大送多少（base64 字數）；再大就不送，告訴模型原因。
 * 跟附件的圖片上限同一個（5 MB）：附件收得進來的圖片，之後用 read_file 從 /附件 再讀也送得出去（2026-12-08，原本約 3 MB 對不上）
 */
export const IMAGE_DATA_MAX = Math.ceil(ATTACHMENT_MAX_IMAGE_BYTES / 3) * 4;

interface McpItem {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
  [k: string]: unknown;
}
interface McpResult {
  content: McpItem[];
  isError?: boolean;
}

const isMcpResult = (v: unknown): v is McpResult =>
  !!v &&
  typeof v === 'object' &&
  Array.isArray((v as McpResult).content) &&
  (v as McpResult).content.every((i) => i && typeof i === 'object' && typeof i.type === 'string');

const cut = (s: string, max: number) =>
  s.length > max
    ? `${s.slice(0, max)}\n（內容已截斷：原本 ${s.length.toLocaleString()} 字，只附上前 ${max.toLocaleString()} 字）`
    : s;

interface Image {
  data: string;
  mediaType: string;
}

/** 把一個 MCP 結果整理成文字，圖片另外拿出來 */
function fromMcp(r: McpResult): { text: string; images: Image[] } {
  const texts: string[] = [];
  const images: Image[] = [];
  for (const item of r.content) {
    if (item.type === 'text') texts.push(String(item.text ?? ''));
    else if (item.type === 'image' && typeof item.data === 'string')
      images.push({ data: item.data, mediaType: String(item.mimeType ?? 'image/png') });
    else {
      // 其他種類（resource、audio…）：不送內容本身，只說明有什麼
      const { data: _d, blob: _b, ...rest } = item as McpItem & { blob?: unknown };
      texts.push(cut(JSON.stringify(rest), 2_000));
    }
  }
  // structuredContent 通常跟文字重複，不送
  return { text: cut(texts.join('\n'), MCP_TEXT_MAX), images };
}

interface ContentItem {
  type: string;
  text?: string;
  data?: string;
  mediaType?: string;
}
/** AI SDK 的 content 輸出（Mastra 轉好的 MCP 結果、Workspace read_file 讀的圖片）：text 和 media（圖片是 base64） */
function fromContent(items: ContentItem[]): { text: string; images: Image[] } {
  const texts: string[] = [];
  const images: Image[] = [];
  for (const i of items) {
    if (i.type === 'text') texts.push(String(i.text ?? ''));
    else if (i.type === 'media' && typeof i.data === 'string' && String(i.mediaType).startsWith('image/'))
      images.push({ data: i.data, mediaType: String(i.mediaType) });
    else texts.push(`（附了一個 ${i.mediaType ?? i.type} 檔案，沒有送出）`);
  }
  return { text: cut(texts.join('\n'), MCP_TEXT_MAX), images };
}

/**
 * 整理請求裡的工具結果：
 * - MCP 結果、read_file 讀的圖片（附件、授權資料夾，技術驗證 34）：只送文字（最多 2 萬字）；圖片在「看圖片」打開時，
 *   用使用者訊息附上（OpenAI 相容格式的工具訊息不能放圖片，AI SDK 會轉成文字），而且只附這一輪最近一次的（要再看就再讀一次）；
 *   關掉時告訴模型有圖片但看不到
 * - 其他工具結果：超過 4 萬字就截斷
 */
export function shapeToolResults(prompt: Prompt, opts: { vision: boolean }): Prompt {
  const roles = prompt.map((m) => m.role);
  // 只附這一輪（使用者最後一則之後）最近一次工具的圖片：前幾輪的不附，不然舊截圖會被當成使用者剛附的圖（2026-12-07）
  const lastTool = roles.lastIndexOf('tool') > roles.lastIndexOf('user') ? roles.lastIndexOf('tool') : -1;
  const out: Message[] = [];
  prompt.forEach((m, idx) => {
    if (m.role !== 'tool') return void out.push(m);
    const attach: Image[] = [];
    const content = m.content.map((part) => {
      if (part.type !== 'tool-result') return part;
      const o = part.output as { type: string; value: unknown };
      // Mastra 已經把 MCP 結果轉成 AI SDK 的 content（text、media）；舊的紀錄或其他情況可能還是 MCP 原本的 { content: [...] }
      const mcp =
        o.type === 'content' && Array.isArray(o.value)
          ? fromContent(o.value as ContentItem[])
          : (o.type === 'json' || o.type === 'error-json') && isMcpResult(o.value)
            ? fromMcp(o.value)
            : undefined;
      if (mcp) {
        const { text, images } = mcp;
        const notes: string[] = [];
        if (images.length) {
          const fit = images.filter((i) => i.data.length <= IMAGE_DATA_MAX);
          const tooBig = images.length - fit.length;
          if (tooBig) notes.push(`（有 ${tooBig} 張圖片太大，沒有送出）`);
          if (!fit.length) {
            /* 都太大 */
          } else if (!opts.vision)
            notes.push(`（這個工具附了 ${fit.length} 張圖片，目前的模型沒有開啟看圖片，所以看不到）`);
          else if (idx === lastTool) {
            attach.push(...fit);
            notes.push(`（這個工具附了 ${fit.length} 張圖片，放在下一則訊息）`);
          } else notes.push(`（之前附的 ${fit.length} 張圖片已省略）`);
        }
        const value = [text, ...notes].filter(Boolean).join('\n') || '（沒有內容）';
        const isError = o.type === 'error-json' || (isMcpResult(o.value) && o.value.isError === true);
        return { ...part, output: { type: isError ? 'error-text' : 'text', value } };
      }
      const s = o.type === 'text' || o.type === 'error-text' ? String(o.value ?? '') : JSON.stringify(o.value ?? null);
      if (s.length <= OTHER_RESULT_MAX) return part;
      const isError = o.type.startsWith('error');
      return { ...part, output: { type: isError ? 'error-text' : 'text', value: cut(s, OTHER_RESULT_MAX) } };
    });
    out.push({ ...m, content } as Message);
    if (attach.length)
      out.push({
        role: 'user',
        content: [
          { type: 'text', text: '（上一個工具回傳的圖片）' },
          ...attach.map((i) => ({ type: 'file' as const, data: i.data, mediaType: i.mediaType })),
        ],
      } as Message);
  });
  return out as Prompt;
}
