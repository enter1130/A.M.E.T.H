// 懸浮球的造型 halo、halo-alt（09 §22）：整個資料夾是獨立的——
// 拿掉這個資料夾，App 照樣建置、執行，只是打那句話不會換角色（ballSkin.ts 用 import.meta.glob 找 ball/*/index.ts）
import './halo.css';
import { makeSkin } from './fx';
import type { SkinModule } from '../../ballSkin';

export const skins: Record<string, SkinModule> = {
  halo: makeSkin(false),
  'halo-alt': makeSkin(true),
};
