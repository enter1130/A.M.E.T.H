// 產品名稱設定：正式名稱 Ameth（2026-12-02 定案，原本的代號是 projectA），所有用到名稱的地方都從這裡讀（見 docs/09 §5、§11）
// 值放在 product.json，因為打包設定（electron-builder）也要讀同一份
//
// 第一次正式發佈前要定案、之後盡量不改的：
//   appId    Windows 的通知、安裝識別；改了系統會當成另一個 App
//   dataDir  使用者資料夾名稱（設定、對話紀錄、加密的 Key 都在這裡）；改了就讀不到舊資料
//   apiName  畫面用的介面 window.<apiName>；給別人換前端用（docs/02 §4），改了別人的前端會壞
// 隨時可以改的：
//   name     畫面上、安裝檔上顯示的名稱
import product from './product.json' with { type: 'json' };

export interface Product {
  /** 顯示名稱 */
  readonly name: string;
  /** App ID（反向網域格式） */
  readonly appId: string;
  /** 使用者資料夾名稱（放在系統的 AppData / Application Support 底下） */
  readonly dataDir: string;
  /** 畫面用的介面名稱：window.<apiName> */
  readonly apiName: string;
}

export const PRODUCT: Product = Object.freeze(product);
