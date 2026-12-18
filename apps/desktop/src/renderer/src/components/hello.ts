// 新對話打招呼的第二行（10 §6.5）：說明目前個人檔案真的能用的事；沒授權資料夾就不提檔案。
// MCP 只寫工具數量、不列名稱：名稱沒有長度限制，裝再多句子也一樣長（2026-12-07 使用者決定；數工具不數伺服器，UI-36 ⑦）。
// 只是畫面上的字，不送給模型
export function helloLine(a: { folders: number; mcp: number }): string {
  const can = a.folders
    ? '我可以幫你找檔案、讀報價單和 PDF、整理資料夾'
    : '我可以回答問題、讀你拖進來的 PDF 和文件、幫你整理重點';
  const mcp = a.mcp > 0 ? `，還能用 ${a.mcp} 個外部工具` : '';
  return `${can}${mcp}，也可以在指定的時間提醒你。`;
}
