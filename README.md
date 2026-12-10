<p align="center">
  <img src="docs/images/readme-icon.png" width="128" alt="Ameth 的圖示：一顆白色的小球">
</p>

<h1 align="center">Ameth</h1>

<p align="center">
  <b>住在你桌面上的個人助理</b><br>
  A.M.E.T.H. — Assistant for Memory, Errands, Tasks & Help
</p>

<p align="center">
  <a href="https://github.com/enter1130/A.M.E.T.H/releases/latest"><b>下載 Windows 版</b></a>
  ·
  <a href="#從原始碼建置">從原始碼建置</a>
  ·
  <a href="docs/README.md">設計文件</a>
</p>

<p align="center">
  <img alt="版本" src="https://img.shields.io/github/v/release/enter1130/A.M.E.T.H?label=%E7%89%88%E6%9C%AC">
  <img alt="Windows" src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D4">
  <img alt="授權" src="https://img.shields.io/badge/%E6%8E%88%E6%AC%8A-MIT-green">
</p>

## 認識 Ameth

Ameth 是一顆待在桌面角落的小白球。有事的時候點它一下，就能請它幫忙：查資料、讀文件、整理檔案、提醒你開會。

它用的是**你自己選的 AI 模型**：填上自己的 API Key，或接公司、自己架的伺服器。對話、記憶、設定都留在你的電腦上，不會傳到我們這裡（我們也沒有伺服器）。

<p align="center">
  <img src="docs/images/readme-chat.png" width="760" alt="主視窗：請助理統計 11 月的報價單，回答裡有一張客戶和金額的表格">
</p>

## 它可以幫你做什麼

### 整理電腦裡的檔案

「把下載資料夾裡的發票都搬到『發票』資料夾。」Ameth 只看得到你授權的資料夾；搬移、寫入之前會先停下來問你，刪除一律丟進資源回收筒，按錯了還救得回來。

<p align="center">
  <img src="docs/images/readme-confirm.png" width="640" alt="確認卡：搬移 3 個發票檔案之前，助理先問要不要允許">
</p>

### 讀完一份很長的文件

把 PDF、Word、Excel、PowerPoint、圖片、文字檔拖進對話就好。80 頁的規章也沒問題：Ameth 會自己搜尋、分段讀需要的地方，再回答你。

### 記得你、提醒你

它會記住你說過的事（「我住台北」「回答簡短一點」），之後的對話都會參考。「下午 3 點提醒我開會」「每週一早上幫我整理上週的會議紀錄」，時間到了用系統通知叫你。

### 隨叫隨到

懸浮球平常安靜待在桌面上，點一下就打開小面板，不用切換視窗；你在看影片、簡報全螢幕的時候，它會自己躲起來。

<p align="center">
  <img src="docs/images/readme-panel.png" width="340" alt="懸浮球的小面板：在桌面上直接跟助理對話">
</p>

### 接上你常用的工具

用 [MCP](https://modelcontextprotocol.io) 加上網頁搜尋、GitHub、Notion、瀏覽器等工具，每個工具都可以設「允許」「詢問」「拒絕」。常用的做法可以存成 Skill，打 `/` 就能叫出來。

### 工作和私人分開

建立好幾個個人檔案，各自有自己的模型、授權資料夾、記憶和對話。

## 下載安裝

1. 到 [Releases](https://github.com/enter1130/A.M.E.T.H/releases/latest) 下載 `Ameth-Setup-0.1.0.exe`（Windows 10／11，64 位元）。
2. 執行安裝檔。第一版沒有程式碼簽章，Windows 會跳出「**Windows 已保護您的電腦**」：按「**其他資訊**」→「**仍要執行**」。
3. 第一次打開會有設定精靈：怎麼稱呼你 → 連接 AI 模型 → 選模型 → 授權資料夾（可以先略過）。

解除安裝時會問要不要一併刪除對話、設定和 API Key，預設是保留。

> 目前是第一版（0.1.0），只支援 Windows；macOS 還沒測過，暫時不提供。

## 接上 AI 模型

- **雲端服務**（OpenAI、Anthropic、Google 等）：填你自己的 API Key。
- **自己架的伺服器**：任何 OpenAI 相容的網址（例如 vLLM、SGLang），或本機的 Ollama。

建議用支援工具呼叫（tool calling）的模型，Ameth 才能用檔案、提醒這些功能。

## 隱私

- **不收集任何資料**，沒有統計、沒有回報。
- 對話、記憶、設定都存在你的電腦（`%APPDATA%\ameth`）。
- API Key 和 MCP 的機密資料用 Windows 內建的加密保存，只有你的 Windows 帳號解得開。
- 會傳出去的只有：送給你設定的 AI 模型的對話內容，以及你自己加的 MCP 工具的呼叫。

## 從原始碼建置

需要 Node.js 22 以上。打包安裝檔的電腦要裝有 Visual C++ 可轉散發套件（x64）：打包時會把裡面的 `vcruntime140.dll` 一起放進安裝檔，使用者不用另外安裝。

```bash
npm install
npm run dev        # 開發模式
npm test           # 單元測試
npm run dist       # 打包成安裝檔（apps/desktop/release/）
```

架構：Electron（視窗、設定、加密）＋ 獨立的 Agent 程序（[Mastra](https://mastra.ai)：對話、工具、記憶）＋ React 畫面。設計文件在 [docs/](docs/README.md)。

## 授權

[MIT](LICENSE) © 2026 enter1130
