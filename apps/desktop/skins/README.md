# 懸浮球造型包（標準）

懸浮球和主視窗打招呼的小角色，可以換成造型包裡的造型（[docs/09](../../../docs/09-開發階段.md) §22）。這份是做造型包的標準：內建的包和自己做的包都照這份。

| 種類       | 放在哪                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------ |
| 內建的包   | 這個資料夾（打包後在安裝資料夾的 `resources/skins/`）                                                                    |
| 自己做的包 | App 資料夾的 `skins/`（Windows：`%APPDATA%\ameth\skins\`）。資料夾名稱跟內建的一樣時取代內建的；讀不進來的話照常用內建的 |

App 啟動時讀造型包；改了之後按設定頁「助理設定」裡「造型包」那一組的「重新載入」，不用重開 App。讀不進來的包整包不用，原因記在 log。

## 1. 檔案

```
<包>/                         資料夾名稱：小寫英文、數字、-
  pack.json                   這包有哪些造型
  style.css                   整包共用的樣式
  <造型>/                      每個造型一個資料夾，名稱就是造型 id
    body-back.html            身體最底層（身體的形狀等）
    accessories.html          身體最上層，每個狀態都有（光環、髮飾）
    body-<狀態>.html           身體最上層，只有那個狀態才有（例如螢幕畫面；會被身體裁切）
    face.html                 臉上，每個狀態都有
    face-<狀態>.html           臉上，只有那個狀態才有
    outside.html              身體外面，每個狀態都有（不會被身體裁切）
    fx-<狀態>.html             那個狀態的特效（取代白球的；沒有＝那個狀態沒有特效）
    swap.html                 換造型動畫的特效
    tray.png  tray@1.5x.png  tray@2x.png     系統匣圖示 16、24、32px（沒有就用白球的）
    icon.svg  icon-small.svg                 （內建的包）圖示原稿：scripts/make-icons.mjs 用它們產生 tray*.png，icon-small 是 32px 以下的簡化版
    icon.png                                 （內建的包）make-icons.mjs 產生的 512px 參考圖
```

- 檔名都是固定的，沒有的檔案就是空的。每個檔案 256 KB 以內。
- 狀態有 10 種：`idle`、`typing`、`shoot`、`work`、`confirm`、`done`、`error`、`alert`、`inhale`、`reject`（見第 4 節）。

## 2. pack.json

```json
{
  "format": 1,
  "scope": "mint",
  "keyframes": "mn-",
  "skins": {
    "mint": { "class": "mint", "swap": "flash", "phrase": "<npm run skin:hash 產生的值>", "name": "薄荷" },
    "mint-dark": { "class": "mint dark", "base": "mint", "swap": "flash", "name": "薄荷（深色）" }
  }
}
```

| 欄位                 | 說明                                                                                                                                                                                                                                                                 |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `format`             | 固定是 `1`                                                                                                                                                                                                                                                           |
| `scope`              | 這包的 class。`style.css` 的每個選擇器都要有 `.<scope>`                                                                                                                                                                                                              |
| `keyframes`          | 這包的前綴（`-` 結尾）。`@keyframes` 的名字和 HTML 裡的 `id` 都要用它開頭                                                                                                                                                                                            |
| `skins.<造型>.class` | 外層加的 class，要包含 scope；同一包的造型可以多加自己的 class 區分（例如 `"halo alt tablet"`）                                                                                                                                                                      |
| `base`               | 沒有的 HTML 片段用同一包另一個造型的（例如只差配色、左右鏡射的）；只能一層，base 本身不能再有 base。系統匣圖示不會借                                                                                                                                                 |
| `swap`               | 換成或換掉這個造型時的動畫：`swallow`（吸進去、吐出另一個，3.4＋3.4 秒；換進或換出都用它）、`ring`（從白球換來時降下來套上、換回白球時飛走，2.4 秒）、`flash`（只閃一下，2.4 秒，預設）、`torii`（鳥居從地面升起、光蓋住時換好、鳥居沉回去，3 秒；換進或換出都用它） |
| `phrase`             | 選填：出現條件（用 `npm run skin:hash` 產生；不分大小寫、全形半形）。沒有的話，放進資料夾就出現在設定頁                                                                                                                                                              |
| `name`               | 設定頁顯示的名字，40 字以內；沒有就顯示造型名稱（id）。名字跟 `phrase` 分開，是給人看的                                                                                                                                                                              |

## 3. 寫法的規定

**會被檢查的**（不符合整包不用）：

- HTML 片段：不能有 `<script>`、`<style>`、`<img>`、`<iframe>`、`<foreignObject>` 等標籤、`on…` 事件屬性、`javascript:`；`href`、`url()` 只能指向 `#id`。可以用 `style="…"`、SVG。
- HTML 裡的 `id`（SVG 的漸層、clipPath）：用包的前綴開頭，例如 `hx-milk`、`xa-iris`。id 在同一個視窗裡是共用的，不加前綴會跟別的包撞。
- `style.css`：每個選擇器都要有 `.<scope>`；`@keyframes` 用包的前綴開頭；只能用一般規則、`@keyframes`、`@media`、`@supports`，不能用 `@import`、`@font-face`、外部 `url()`。

**約定**（不會被檢查，但內建的包都照這樣）：

- **只有某個狀態才有的東西，放進那個狀態的檔案**（`body-<狀態>`、`face-<狀態>`、`fx-<狀態>`），不要全部放進 `accessories.html` 再用 CSS 藏起來、打開。
- **會被藏起來的東西不要放**：例如不要放白球的「? !」再用 CSS 藏掉；不要就讓那個 `fx-<狀態>.html` 空著。
- **只差配色或鏡射的造型用 `base`**，只放不一樣的檔案，不要整份複製。
- **`style.css` 用 Prettier 排版**（`npx prettier --write`），開頭用這個格式：

```css
/* 造型包 <包>：<一句話說這包長什麼樣>
   造型：<每個造型 id，怎麼不一樣>
   自己的元素：<class 是什麼（在哪個檔案）>、…
   規則：每條規則都在 .<scope> 底下；@keyframes、SVG id 用 <前綴> 開頭 */
```

## 4. 懸浮球的結構

球用 80×80 的座標畫（圓心 40,40，半徑 40），桌面上整顆縮成 0.75 倍（60px）。視窗是 160×140，球心在 (80, 70)，球外面還有空間畫光環、特效。

```
.fb.<造型的 class>.<外層狀態>          data-state="<狀態>"
  .stagebox
    .bot.<狀態的 class>
      .shadow
      .unit
        .body
          div          ← body-back.html
          .hl          白球的高光
          .face
            .eyewrap > .eyeset.eyes > i×2、.eyeset.cv > i×2、.eyeset.hp > i×2（睜眼、閉眼、笑眼）
            b.mouth、b.xm
            span       ← face.html ＋ face-<狀態>.html
          div          ← accessories.html ＋ body-<狀態>.html
        div            ← outside.html
        .fx            ← fx-<狀態>.html
```

| 狀態      | `.bot` 的 class | 什麼時候                 |
| --------- | --------------- | ------------------------ |
| `idle`    | `idle-a`        | 待機                     |
| `typing`  | `typ loop`      | 小面板有字還沒送出       |
| `shoot`   | `typ`           | 送出那一下（1.1 秒）     |
| `work`    | `work work-a`   | 回答中                   |
| `confirm` | `conf conf-a`   | 等你確認                 |
| `done`    | `done done-a`   | 完成（播一輪 2.4 秒）    |
| `error`   | `err err-a`     | 失敗（播一輪 3.2 秒）    |
| `alert`   | `alert alert-a` | 提醒到點                 |
| `inhale`  | `drag drag-b`   | 拖檔案進來（吸）         |
| `reject`  | `rej rej-a`     | 拖了不支援的檔案（搖頭） |

`.fb` 上的外層狀態：`appear`、`vanish`（出現、隱藏）、`from-left`、`peek-left`、`peek-right`（在邊緣偷看）、`land`、`press`、`held`、`putdown`（按住、抓起、放下）、`hold`（吸檔案停在吸氣）、`sq`（小面板展開收起時壓一下）、`shoot`。

白球的特效 class 可以直接用（樣式在白球的 `anim.css`、`ball.css`，照內建包的 `fx-*.html` 抄）：`.drop`（汗）、`.star`（完成的星星）、`.gl`（失敗的線）、`.suck` / `.sk`（吸檔案的氣流）、`.doc`（檔案）、`.mk.q` / `.mk.x`（? !）、`.o3`（紙飛機）。

## 5. 主視窗的小角色

```
.hbot(.happy).<造型的 class>
  .shadow
  .body
    div        ← body-back.html
    .hl
    .eyes > i×2、.hp > i×2
    div        ← face.html ＋ accessories.html
  div          ← outside.html
```

樣式寫在 `.hbot.<scope> …` 底下；沒有狀態（`body-<狀態>`、`face-<狀態>`、`fx-<狀態>` 不會出現），只有待機和 `.happy`（設定精靈完成時的笑眼）。

白球的長相（顏色變數 `--body`、`--feature`，影子、身體、高光、眼睛、笑眼）懸浮球和這個小角色共用 App 的 `bot.css`；眨眼的動畫叫 `blink`（2026-12-14 以前主視窗另有一個 `hblink`，已經拿掉，自己做的包有用到的請改成 `blink`）。

## 6. 換造型的動畫

動作是共用的（`ball.css`），造型只提供特效 `swap.html`，放在 `div.swapfx.<造型的 class>` 裡：

```
swallow：.swapbox.a（吸，3.4 秒）→ .swapbox.b（吐，3.4 秒）
  div.swapfx.<class>   ← swap.html（吸東西的那個，例如一隻眼睛）
  div.from.<舊的>  div.to.<新的>      兩顆都是待機的樣子
ring、flash：.hswap.in / .hswap.out / .hswap.morph（2.4 秒）
  div.from  div.to
  div.swapfx.<class>   ← swap.html；最外層 class 是 fly 的，in 時從上面降下來、out 時往上飛走
  div.burst            閃一下
torii：.hswap.torii（3 秒）
  div.swapfx.<class>   ← swap.html（鳥居）；在兩個角色後面，整層從地面升起、最後沉回去
  div.from  div.to
  div.burst            鳥居裡的光，蓋在最前面，最亮時換好
```

兩邊一個是 `swallow`、一個是 `torii` 時用 `swallow`；有一邊是 `torii`（另一邊不是 `swallow`）就用 `torii`。

特效的樣式寫成 `.swapbox.a .<scope>.swapfx …`、`.hswap .<scope>.swapfx …`。

## 7. 做一個新的包

1. 在 `skins/` 開一個資料夾，寫 `pack.json`（選好 scope、前綴）。
2. 寫 `style.css`（照第 3 節的開頭格式），每條規則都在 `.<scope>` 底下。
3. 每個造型開一個資料夾，放需要的 HTML 片段（只放有用到的檔名）。
4. 需要出現條件的話：用 `npm run skin:hash` 產生，填進 pack.json。
5. 系統匣圖示：放 `tray*.png`；內建的包放 `icon.svg`、`icon-small.svg`，再跑 `npx electron scripts/make-icons.mjs`。
6. 按設定頁「助理設定」→「造型包」的「重新載入」（或重開 App）看；讀不進來的話看 log（`%APPDATA%\ameth\logs\main.log`，「造型包讀不進來」）。

內建的兩個包可以當範例：`xiaoai/`（特效放在 `fx-<狀態>`）、`halo/`（螢幕畫面放在 `body-<狀態>`，`halo-alt` 用 `base`）。
