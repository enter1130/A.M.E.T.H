// 請求送給模型之前先整理（每次呼叫模型前處理整個請求，包含舊的對話紀錄；資料庫裡的原始紀錄不動）：
// - 工具結果（2026-11-27，使用者用 windows-mcp 的 Snapshot 後對話整個壞掉）：Mastra 把工具回傳的整包物件轉成文字放進請求；
//   MCP 的截圖是 base64，一張就幾十萬字，超過模型能處理的長度，伺服器回 400，而且這段留在對話紀錄裡，之後每一題都失敗。
//   這裡處理過，已經壞掉的對話也會恢復。畫面上的截斷（toolText.ts 的 5,000 字）只影響顯示
// - 「看圖片」照現在的設定（05「以最新的設定為準」）：關掉時工具的圖、附件的圖都不送，規則都在這裡
import type { LanguageModelMiddleware } from 'ai';
import {
  ATTACHMENT_MAX_IMAGE_BYTES,
  cutText,
  mcpContent,
  mcpItemToModel,
  type Base64Image,
  type McpItem,
  type McpModelItem,
} from '@projecta/shared';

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

/** 圖片太大不送（超過 IMAGE_DATA_MAX）；縮圖和整理請求都用這一個判斷 */
const tooBig = (data: string) => data.length > IMAGE_DATA_MAX;

/** 請 Main 縮小一張圖（base64）；縮了還是太大、讀不出來回 null */
export type ShrinkImage = (data: string) => Promise<Base64Image | null>;

/**
 * MCP 工具結果給模型看的樣子（Mastra 原生的 toModelOutput：工具執行完算一次、存進資料庫，之後每次呼叫模型都用存好的；
 * 2026-12-14，技術驗證 80）。只有圖片超過上限、而且縮得下來時才換成縮過的圖；其他回 undefined，照 Mastra 原本的轉法。
 * 縮不了不丟錯（丟錯 Mastra 會把整個工具當成失敗）：照原樣，shapePrompt 照規則不送、告訴模型原因
 */
export async function mcpModelOutput(result: unknown, shrink?: ShrinkImage): Promise<unknown> {
  const items = mcpContent(result);
  if (!shrink || !items) return undefined;
  const big = items.filter((i) => i.type === 'image' && typeof i.data === 'string' && tooBig(i.data));
  if (!big.length) return undefined;
  const small = new Map<McpItem, Base64Image>();
  for (const i of big) {
    const r = await shrink(String(i.data)).catch(() => null);
    if (r) small.set(i, r);
  }
  if (!small.size) return undefined;
  return { type: 'content', value: items.map((i) => mcpItemToModel(i, small.get(i))) };
}

/** AI SDK 的 content 輸出（MCP 結果、Workspace read_file 讀的圖片）：文字合在一起，圖片（media，base64）另外拿出來 */
function fromContent(items: McpModelItem[]): { text: string; images: Base64Image[] } {
  const texts: string[] = [];
  const images: Base64Image[] = [];
  for (const i of items) {
    if (i.type === 'text') texts.push(String(i.text ?? ''));
    else if (i.type === 'media' && typeof i.data === 'string' && String(i.mediaType).startsWith('image/'))
      images.push({ data: i.data, mediaType: String(i.mediaType) });
    else texts.push(`（附了一個 ${i.mediaType ?? i.type} 檔案，沒有送出）`);
  }
  return { text: cutText(texts.join('\n'), MCP_TEXT_MAX), images };
}

/**
 * 看圖片關掉時，拿掉使用者訊息裡的圖片（AI SDK 裡是 mediaType 為 image/* 的 file，附件的圖片放在這裡）。
 * 附件標記是文字，會留著：模型知道那裡有一張圖，但看不到內容；只有圖片的那則換成「（圖片）」
 */
function withoutImages(m: Message): Message {
  if (m.role !== 'user') return m;
  const content = m.content.filter((p) => !(p.type === 'file' && p.mediaType.startsWith('image/')));
  return content.length === m.content.length
    ? m
    : { ...m, content: content.length ? content : [{ type: 'text' as const, text: '（圖片）' }] };
}

/**
 * 整理請求：
 * - MCP 結果、read_file 讀的圖片（附件、授權資料夾，技術驗證 34）：只送文字（最多 2 萬字）；圖片在「看圖片」打開時，
 *   用使用者訊息附上（OpenAI 相容格式的工具訊息不能放圖片，AI SDK 會轉成文字），而且只附這一輪最近一次的（要再看就再讀一次）；
 *   關掉時告訴模型有圖片但看不到
 * - 其他工具結果：超過 4 萬字就截斷
 * - 看圖片關掉時，使用者訊息裡的圖片（附件）也拿掉
 */
export function shapePrompt(prompt: Prompt, opts: { vision: boolean }): Prompt {
  const roles = prompt.map((m) => m.role);
  // 只附這一輪（使用者最後一則之後）最近一次工具的圖片：前幾輪的不附，不然舊截圖會被當成使用者剛附的圖（2026-12-07）
  const lastTool = roles.lastIndexOf('tool') > roles.lastIndexOf('user') ? roles.lastIndexOf('tool') : -1;
  const out: Message[] = [];
  prompt.forEach((m, idx) => {
    if (m.role !== 'tool') return void out.push(opts.vision ? m : withoutImages(m));
    const attach: Base64Image[] = [];
    const content = m.content.map((part) => {
      if (part.type !== 'tool-result') return part;
      const o = part.output as { type: string; value: unknown };
      // MCP 結果有圖片時 Mastra 轉成 AI SDK 的 content（text、media）；只有文字的照 MCP 原本的 { content: [...] }（json）送來，
      // 先換成同樣的 content 再整理（structuredContent 通常跟文字重複，不送）
      const mcp = o.type === 'json' || o.type === 'error-json' ? mcpContent(o.value) : null;
      const items =
        o.type === 'content' && Array.isArray(o.value)
          ? (o.value as McpModelItem[])
          : mcp?.map((i) => mcpItemToModel(i));
      if (items) {
        const { text, images } = fromContent(items);
        const notes: string[] = [];
        if (images.length) {
          const fit = images.filter((i) => !tooBig(i.data));
          const dropped = images.length - fit.length;
          if (dropped) notes.push(`（有 ${dropped} 張圖片太大，沒有送出）`);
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
        // MCP 回報的錯誤 Mastra 預設丟錯（onToolError: 'throw'），不會是 isError 的結果
        const isError = o.type === 'error-json';
        return { ...part, output: { type: isError ? 'error-text' : 'text', value } };
      }
      const s = o.type === 'text' || o.type === 'error-text' ? String(o.value ?? '') : JSON.stringify(o.value ?? null);
      if (s.length <= OTHER_RESULT_MAX) return part;
      const isError = o.type.startsWith('error');
      return { ...part, output: { type: isError ? 'error-text' : 'text', value: cutText(s, OTHER_RESULT_MAX) } };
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
