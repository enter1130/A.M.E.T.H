// MCP 工具回傳的圖片超過上限時縮小再給模型看（2026-12-14，技術驗證 80）：Agent 那邊沒有 nativeImage，由 Main 代做。
// 長邊縮到 2048 存 PNG；還是超過上限（雜訊多、壓不小的圖）改存 JPEG（品質 85）；再不行就回 null（照原本的規則不送）
import { nativeImage } from 'electron';
import { ATTACHMENT_MAX_IMAGE_BYTES, type Base64Image } from '@projecta/shared';

/** 縮小後長邊最多幾像素 */
const SHRINK_LONG_SIDE = 2048;

export function shrinkImage(data: string): Base64Image | null {
  const img = nativeImage.createFromBuffer(Buffer.from(data, 'base64'));
  if (img.isEmpty()) return null;
  const { width, height } = img.getSize();
  const scale = Math.min(1, SHRINK_LONG_SIDE / Math.max(width, height));
  const small = scale < 1 ? img.resize({ width: Math.round(width * scale), quality: 'good' }) : img;
  const png = small.toPNG();
  if (png.length <= ATTACHMENT_MAX_IMAGE_BYTES) return { data: png.toString('base64'), mediaType: 'image/png' };
  const jpg = small.toJPEG(85);
  return jpg.length <= ATTACHMENT_MAX_IMAGE_BYTES ? { data: jpg.toString('base64'), mediaType: 'image/jpeg' } : null;
}
