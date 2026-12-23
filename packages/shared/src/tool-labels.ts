// 內建工具的中文名稱（10 §2）：步驟、確認卡、任務的「不用問就可以做的操作」都用這一張。
// 名稱跟 packages/tools 一致（畫面在沙盒裡，不 import Node 的套件）；MCP 工具用伺服器上原本的名稱，不在這裡
export const TOOL_LABELS: Record<string, string> = {
  updateWorkingMemory: '更新長期記憶',
  // 本機檔案和附件（07 §3、09 §24）：Mastra Workspace 原生的工具，加上 App 的搬移、複製、刪除、讀文件
  mastra_workspace_list_files: '列出資料夾',
  mastra_workspace_read_file: '讀取檔案',
  mastra_workspace_grep: '搜尋內容',
  mastra_workspace_file_stat: '檔案資訊',
  mastra_workspace_write_file: '寫入檔案',
  mastra_workspace_edit_file: '修改檔案',
  mastra_workspace_mkdir: '建立資料夾',
  moveFiles: '搬移 / 改名',
  copyFiles: '複製',
  deleteFiles: '刪除',
  readDocument: '讀文件',
  // 計算（Code mode，技術驗證 62）：模型寫的程式讀試算表、算數
  execute_typescript: '計算',
  listTasks: '查看任務',
  updateTask: '修改任務',
  deleteTask: '刪除任務',
  ping: '測試工具',
  // MCP 工具很多時（09 §14）：Mastra 的工具搜尋，模型先搜尋、載入才使用
  search_tools: '搜尋工具',
  load_tool: '載入工具',
  // Skill（第二版，09 §17）：Mastra 原生的三個工具
  skill: '使用 Skill',
  skill_read: '讀 Skill 的參考檔',
  skill_search: '搜尋 Skill',
  // 對話中的 Skill（09 §17 步驟 6、UI-42）
  skill_list: '查看 Skill',
  skill_create: '新增 Skill',
  skill_update: '修改 Skill',
  skill_delete: '刪除 Skill',
  // 任務（09 §19 步驟 4、§29）；提醒就是只提醒的任務
  createTask: '新增任務',
};
