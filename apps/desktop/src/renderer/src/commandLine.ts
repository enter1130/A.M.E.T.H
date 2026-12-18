// 本機 MCP 伺服器的「指令」欄（設定頁）：存的是指令＋參數陣列，畫面上是一行字。
// 兩邊互轉什麼參數都轉得回來：有空白、雙引號或空的參數用雙引號包起來，裡面的雙引號寫兩個（""）。
// 不用反斜線跳脫：Windows 的路徑本來就有反斜線

/** 雙引號包起來的一段（裡面的 "" 是一個雙引號） */
const QUOTED = /"((?:[^"]|"")*)"/g;
/** 一個參數：沒有空白的字和雙引號包起來的段接在一起（--name="a b"） */
const PART = /(?:[^\s"]+|"(?:[^"]|"")*")+/g;

/** 指令＋參數 → 一行字 */
export const joinCommand = (command?: string, args?: string[]): string =>
  command
    ? [command, ...(args ?? [])]
        .map((p) => (p === '' || /[\s"]/.test(p) ? `"${p.replaceAll('"', '""')}"` : p))
        .join(' ')
    : '';

/** 「npx -y @x/server」→ 指令和參數 */
export function splitCommand(line: string): { command: string; args: string[] } {
  const parts = (line.match(PART) ?? []).map((p) =>
    p.replace(QUOTED, (_all, inner: string) => inner.replaceAll('""', '"')),
  );
  return { command: parts[0] ?? '', args: parts.slice(1) };
}
