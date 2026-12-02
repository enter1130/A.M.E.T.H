// 懸浮球的角色（09 §22）：白球（預設）／彩蛋造型（輸入框打那句話切換，設定存在 Main）
// 每個造型整個放在 ball/ 底下自己的資料夾，這裡用 import.meta.glob 找 ball/*/index.ts：資料夾拿掉就少一個造型，建置不會壞
import { useEffect, useState } from 'react';
import { getApi, type BallSkin } from '@projecta/shared';
import type { BallState } from './ball/fx';

/** 一個造型提供的東西（都是固定的 HTML 字串，不含使用者的內容） */
export interface SkinModule {
  /** 外層加的 class：造型的樣式都用它開頭 */
  cls: string;
  /** 切換動畫用哪一種：aleph（阿列夫一吸掉、吐出）、halo（光環降下來、飛走） */
  swap: 'aleph' | 'halo';
  /** 放在 .body 最前面：身體的形狀等 */
  bodyBack: string;
  /** 放在 .body 最後面：光環、髮飾、螢幕畫面 */
  accessories: string;
  /** 放在 .face 裡（每個狀態都有） */
  face: string;
  /** 放在 .face 裡（只有某些狀態） */
  stateFace?: Partial<Record<BallState, string>>;
  /** 放在 .unit 裡、身體後面（不會被身體裁掉） */
  outside?: string;
  /** 每種狀態的特效（取代白球的） */
  fx: Record<BallState, string>;
  /** 切換動畫的特效（aleph：眼睛＋被吸的小方塊；halo：飛的光環） */
  swapFx: string;
}

const found = import.meta.glob<Record<string, SkinModule>>('./ball/*/index.ts', { eager: true, import: 'skins' });
const MODULES: Partial<Record<BallSkin, SkinModule>> = Object.assign({}, ...Object.values(found));

/** 某個角色的模組；白球、資料夾不在是 null */
export function skinModule(skin: BallSkin): SkinModule | null {
  return skin === 'ball' ? null : (MODULES[skin] ?? null);
}

/** 某個角色外層要加的 class（白球是空的） */
export const skinClass = (skin: BallSkin) => skinModule(skin)?.cls ?? '';

/**
 * 目前的角色：一開始問 Main，之後跟著那句話切換（所有視窗一起換）。
 * 還沒問到是 null——懸浮球靠這個分辨「剛打開 App」（直接顯示）和「打了那句話」（播切換動畫）。
 * 模組不在的角色當成白球
 */
export function useBallSkin(): BallSkin | null {
  const [skin, setSkin] = useState<BallSkin | null>(null);
  useEffect(() => {
    const api = getApi();
    let live = true;
    api.app.getSettings().then(
      (s) => live && setSkin(s.ballSkin ?? 'ball'),
      () => {},
    );
    const off = api.app.onBallSkinChanged(setSkin);
    return () => {
      live = false;
      off();
    };
  }, []);
  if (!skin) return null;
  return skinModule(skin) ? skin : 'ball';
}
