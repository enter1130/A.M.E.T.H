// 彩蛋「小愛」（09 §22）：懸浮球和主視窗小角色的另一個造型。整個資料夾是獨立的——
// 拿掉這個資料夾，App 照樣建置、執行，只是打「阿列夫一」不會換角色（ballSkin.ts 用 import.meta.glob 找 ball/*/index.ts）
import './xiaoai.css';
import { ACCESSORIES, BODY_BACK, FACE, FX, SWAP_FX } from './fx';
import type { SkinModule } from '../../ballSkin';

export const skins: Record<string, SkinModule> = {
  xiaoai: {
    cls: 'xiaoai',
    swap: 'aleph',
    bodyBack: BODY_BACK,
    accessories: ACCESSORIES,
    face: FACE,
    fx: FX,
    swapFx: SWAP_FX,
  },
};
