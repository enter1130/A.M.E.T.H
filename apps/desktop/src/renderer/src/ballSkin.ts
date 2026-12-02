// 懸浮球的角色（09 §22）：白球（預設）／彩蛋「小愛」（輸入框打「阿列夫一」切換，設定存在 Main）
// 小愛整個放在 ball/xiaoai/ 資料夾，這裡用 import.meta.glob 找：資料夾拿掉就只剩白球，建置不會壞
import { useEffect, useState } from 'react';
import { getApi, type BallSkin } from '@projecta/shared';
import type { BallState } from './ball/fx';

/** 一個造型提供的東西（都是固定的 HTML 字串，不含使用者的內容） */
export interface SkinModule {
  /** 放在 .body 最前面：身體的形狀、故障色偏、下襬的小方塊 */
  bodyBack: string;
  /** 放在 .body 最後面：光環、髮飾 */
  accessories: string;
  /** 放在 .face 裡：臉紅 */
  face: string;
  /** 每種狀態的特效（取代白球的） */
  fx: Record<BallState, string>;
  /** 切換動畫：阿列夫一的眼睛＋被吸的小方塊 */
  swapFx: string;
}

const found = import.meta.glob<SkinModule>('./ball/xiaoai/index.ts', { eager: true, import: 'xiaoai' });
/** 小愛的模組；資料夾不在就是 null */
export const xiaoai: SkinModule | null = Object.values(found)[0] ?? null;

/**
 * 目前的角色：一開始問 Main，之後跟著「阿列夫一」切換（所有視窗一起換）。
 * 還沒問到是 null——懸浮球靠這個分辨「剛打開 App」（直接顯示）和「打了阿列夫一」（播切換動畫）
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
  return xiaoai ? skin : skin && 'ball';
}
