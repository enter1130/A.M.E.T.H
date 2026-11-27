// 任務（07 §5）：第一版只有提醒（單次定時＋只提醒）；資料用任務的結構，之後加其他類型不用重做

/** 狀態：等待中 / 已提醒 / 錯過（App 沒開時到點）/ 已取消（含錯過的按「知道了」） */
export type TaskStatus = 'pending' | 'notified' | 'missed' | 'cancelled';

/** tasks.json 裡的一筆（Main 保存） */
export interface Task {
  id: string;
  profileId: string;
  /** 建立這個任務的對話 */
  threadId: string | null;
  /** 觸發方式：第一版只有單次（ISO 時間） */
  trigger: { kind: 'once'; at: string };
  /** 動作：第一版只有提醒 */
  action: { kind: 'remind'; text: string };
  createdAt: string;
  status: TaskStatus;
  /** 狀態最後改變的時間（清掉 30 天前的已提醒、已取消用） */
  updatedAt: string;
}

/** 設定頁「任務」的一列（目前個人檔案的錯過和等待中，10 §4.6） */
export interface TaskInfo {
  id: string;
  text: string;
  at: string;
  status: 'pending' | 'missed';
  threadId: string | null;
  /** 建立它的對話的標題；對話刪掉了是 null（「來自已刪除的對話」，09 §9 決定 ⑤）；讀不到（Agent 重新啟動中）時沒有 */
  threadTitle?: string | null;
}

/** 提醒內容最多幾個字 */
export const TASK_TEXT_MAX = 200;
/** 已提醒、已取消的保留幾天 */
export const TASK_KEEP_DAYS = 30;

const WEEK = '日一二三四五六';
/** 介面上的時間：11/28（五）17:00 */
export function fmtTaskTime(iso: string | Date): string {
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()}（${WEEK[d.getDay()]}）${p(d.getHours())}:${p(d.getMinutes())}`;
}
