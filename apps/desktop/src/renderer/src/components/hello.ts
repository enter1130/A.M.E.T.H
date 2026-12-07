// 新對話打招呼的第二行（10 §6.5）：說明目前個人檔案真的能用的事；沒授權資料夾就不提檔案。
// 只是畫面上的字，不送給模型

/** 一次最多列幾個 MCP 伺服器的名稱 */
const MCP_NAMES_SHOWN = 2;

export function helloLine(a: { folders: number; mcpNames: string[] }): string {
  const can = a.folders
    ? '我可以幫你找檔案、讀報價單和 PDF、整理資料夾'
    : '我可以回答問題、讀你拖進來的 PDF 和文件、幫你整理重點';
  const names = a.mcpNames.map((n) => n.trim()).filter(Boolean);
  const mcp = names.length
    ? `，還能用 ${names.slice(0, MCP_NAMES_SHOWN).join('、')}${names.length > MCP_NAMES_SHOWN ? ` 等 ${names.length} 個工具` : ''}`
    : '';
  return `${can}${mcp}，也可以在指定的時間提醒你。`;
}
