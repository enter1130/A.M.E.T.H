// 線條圖示（跟 mockup 同一組 SVG；不用 emoji、不用 SF Symbols）
import type { ReactNode } from 'react';

const S = (props: { children: ReactNode; w?: number; className?: string }) => (
  <svg
    className={props.className}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={props.w ?? 2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    {props.children}
  </svg>
);

export const IcSidebar = () => (
  <S>
    <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
    <path d="M9.5 4.5v15" />
  </S>
);
/** 個人檔案（線條人像，UI-05 小面板的標題列） */
export const IcPerson = () => (
  <S>
    <circle cx="12" cy="12" r="9" />
    <circle cx="12" cy="10" r="3" />
    <path d="M6.5 18.2a6.5 6.5 0 0 1 11 0" />
  </S>
);
export const IcPlus = () => (
  <S w={2.2}>
    <path d="M12 5v14M5 12h14" />
  </S>
);
export const IcSearch = () => (
  <S>
    <circle cx="11" cy="11" r="7" />
    <path d="M20 20l-3.5-3.5" />
  </S>
);
export const IcGear = () => (
  <S>
    <circle cx="12" cy="12" r="3" />
    <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
  </S>
);
/** 任務：打勾的清單（2026-12-23，原本是時鐘，跟時間欄一樣） */
export const IcTasks = () => (
  <S>
    <path d="M3.5 6.5l1.6 1.6L8 5M3.5 16l1.6 1.6L8 14.5M12 7h8.5M12 16.5h8.5" />
  </S>
);
/** 時間欄：時鐘 */
export const IcClock = () => (
  <S>
    <circle cx="12" cy="12" r="8.5" />
    <path d="M12 7.5V12l3 2" />
  </S>
);
/** 日期欄（UI-17：月曆） */
export const IcCalendar = () => (
  <S>
    <rect x="3.5" y="5" width="17" height="15" rx="2.5" />
    <path d="M3.5 10h17M8 3v4M16 3v4" />
  </S>
);
/** 一般（UI-03） */
export const IcGeneral = () => (
  <S>
    <circle cx="12" cy="12" r="3" />
    <path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M5 19l2-2M17 7l2-2" />
  </S>
);
export const IcSend = () => (
  <S w={2.2}>
    <path d="M12 19V5M5 12l7-7 7 7" />
  </S>
);
export const IcStop = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <rect x="5" y="5" width="14" height="14" rx="2.5" fill="currentColor" />
  </svg>
);
/** 往下的箭頭（側欄的個人檔案選單） */
export const IcChevDown = () => (
  <S w={2.4} className="chev">
    <path d="M7 10l5 5 5-5" />
  </S>
);
/** 提醒 */
export const IcBell = () => (
  <S>
    <path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4" />
  </S>
);
/** 手動的任務（任務卡）：▶ */
export const IcPlay = () => (
  <S>
    <path d="M8 5.5v13l10-6.5z" />
  </S>
);
/** 工具步驟的狀態：圓圈＋符號（顏色由步驟給） */
const Step = ({ children }: { children: ReactNode }) => (
  <S w={1.8}>
    <circle cx="12" cy="12" r="9" />
    {children}
  </S>
);
export const IcStepOk = () => (
  <Step>
    <path d="M8 12.5l2.7 2.7L16 9.8" />
  </Step>
);
export const IcStepBad = () => (
  <Step>
    <path d="M9.2 9.2l5.6 5.6M14.8 9.2l-5.6 5.6" />
  </Step>
);
/** 等你確認、登入、回答：問號，跟懸浮球等確認時的「?」一樣（驚嘆號只給錯誤） */
export const IcStepWait = () => (
  <Step>
    <path d="M9.5 9.6a2.6 2.6 0 1 1 3.7 2.4c-.8.4-1.2.9-1.2 1.7M12 16.6v.2" />
  </Step>
);
export const IcStepStop = () => (
  <Step>
    <rect x="9" y="9" width="6" height="6" rx="1" />
  </Step>
);
export const IcDown = () => (
  <S w={2.2}>
    <path d="M12 5v14M5 12l7 7 7-7" />
  </S>
);
export const IcChev = () => (
  <S w={2.4} className="chev">
    <path d="M9 6l6 6-6 6" />
  </S>
);
export const IcBack = () => (
  <S>
    <path d="M15 18l-6-6 6-6" />
  </S>
);
export const IcCopy = () => (
  <S>
    <rect x="8" y="8" width="12" height="12" rx="2" />
    <path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3" />
  </S>
);
export const IcAlert = () => (
  <S className="ic">
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7.5v5.5M12 16.5v.01" />
  </S>
);
/** 警告（三角形＋驚嘆號）：不能用的狀態，例如 Skill 缺少 MCP 伺服器（UI-11） */
export const IcWarn = () => (
  <S className="ic">
    <path d="M12 4 2.8 19.5h18.4z" />
    <path d="M12 10v4.2M12 17h.01" />
  </S>
);
export const IcPencil = () => (
  <S>
    <path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" />
  </S>
);
export const IcTrash = () => (
  <S>
    <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" />
  </S>
);
/** 打勾；hidden：佔位但不顯示（選單裡沒選的那幾項） */
export const IcCheck = ({ hidden }: { hidden?: boolean }) => (
  <S w={2.6} className={hidden ? 'ck no' : 'ck'}>
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </S>
);
/** 選取（側欄的選取模式，UI-04）：圓圈加勾 */
export const IcSelect = () => (
  <S>
    <circle cx="12" cy="12" r="9" />
    <path d="M8 12.5l2.7 2.7L16 9.5" />
  </S>
);
export const IcKey = () => (
  <S>
    <path d="M15 7a4 4 0 1 1-3.9 4.9L4 19v-3h2v-2h2l1.1-1.1A4 4 0 0 1 15 7z" />
    <circle cx="16" cy="10" r="1" />
  </S>
);
export const IcSpark = () => (
  <S>
    <path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4z" />
    <path d="M19 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z" />
  </S>
);
/** 設定頁分類圖示（照 UI-03） */
export const IcModel = () => (
  <S>
    <path d="M4 6h16v10H8l-4 4z" />
  </S>
);
export const IcProviders = () => (
  <S>
    <circle cx="8" cy="15" r="4" />
    <path d="M11 12l9-9M17 6l3 3M15 8l2 2" />
  </S>
);
export const IcImage = () => (
  <S>
    <path d="M4 5h16v14H4z" />
    <circle cx="9" cy="10" r="1.6" />
    <path d="M20 16l-5-5-8 8" />
  </S>
);
/** 長期記憶：筆記本 */
export const IcMemory = () => (
  <S>
    <rect x="5.5" y="3.5" width="14" height="17" rx="2" />
    <path d="M3.5 8h4M3.5 12h4M3.5 16h4M11 8.5h5M11 12.5h5" />
  </S>
);
/** 深度思考：燈泡 */
export const IcBulb = () => (
  <S>
    <path d="M12 3a6 6 0 0 0-3.5 10.9V17h7v-3.1A6 6 0 0 0 12 3zM9.5 21h5" />
  </S>
);
/** 上下文長度（模型頁，2026-12-08） */
export const IcContext = () => (
  <S>
    <path d="M4 6h16M4 12h16M4 18h10" />
  </S>
);
/** 整理長對話（UI-16） */
export const IcOrganize = () => (
  <S>
    <path d="M4 5h16M4 9h16M12 12v8M8.5 16.5 12 20l3.5-3.5" />
  </S>
);
/** 檔案：附件、存好的檔案、Skill 的參考檔 */
export const IcFile = () => (
  <S>
    <path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z" />
    <path d="M14 3v5h5" />
  </S>
);
/** MCP 伺服器（UI-03） */
export const IcMcp = () => (
  <S>
    <path d="M9 7V3M15 7V3M6 7h12v5a6 6 0 0 1-12 0zM12 18v3" />
  </S>
);
/** Skill（UI-06）：一大一小的星芒（2026-12-02 使用者要求，原本是一張紙） */
export const IcSkill = () => (
  <S w={1.8}>
    <path d="M10 6c.7 4.3 2.7 6.3 7 7-4.3.7-6.3 2.7-7 7-.7-4.3-2.7-6.3-7-7 4.3-.7 6.3-2.7 7-7z" />
    <path d="M18 3c.3 1.8 1.2 2.7 3 3-1.8.3-2.7 1.2-3 3-.3-1.8-1.2-2.7-3-3 1.8-.3 2.7-1.2 3-3z" />
  </S>
);
export const IcFolder = () => (
  <S>
    <path d="M3 7h6l2 2h10v10H3z" />
  </S>
);
/** 附件球（UI-04） */
export const IcClip = () => (
  <S>
    <path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9" />
  </S>
);
