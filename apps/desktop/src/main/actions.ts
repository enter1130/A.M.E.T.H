// 畫面（handlers.ts）和 Agent（agent-requests.ts）都會做的事：同一份做法，存完一樣通知、記錄
import { taskSkillId, taskSkillProblem, type SkillDraft, type TaskDraft, UserError } from '@projecta/shared';
import type { HandlerDeps } from './handlers.js';
import type { ConfigStore } from './store/config.js';

export type ActionDeps = Pick<HandlerDeps, 'cfg' | 'log' | 'tasks' | 'skills' | 'onTasksChanged' | 'onSkillsChanged'>;

/** 有這個個人檔案才回傳它的 ID（Agent 帶來的 resourceId 要檢查） */
export function checkedProfileId(cfg: ConfigStore, id: unknown): string {
  const rid = String(id ?? '');
  if (!cfg.listProfiles().some((p) => p.id === rid)) throw new UserError('找不到這個個人檔案');
  return rid;
}

/** 新增或修改任務（帶 ID 是修改）：只能改這個個人檔案等待中的；預先允許在 TaskStore 檢查 */
export function saveTask(
  d: ActionDeps,
  profileId: string,
  threadId: string | null,
  draft: unknown,
  id: unknown,
  /** 修改時打開的那份內容：跟現在存的不一樣就不存（全面檢查 08A-15） */
  base?: unknown,
): string {
  if (!draft || typeof draft !== 'object') throw new UserError('任務的內容不正確');
  const editId = typeof id === 'string' && id ? id : undefined;
  // 指定的 Skill 要在、要在這個個人檔案啟用（跟表單同一句，UI-40）：助理填錯的也擋下，不會到點才失敗
  const enabled = d.cfg.skillsEnabled(profileId);
  const ids = d.skills.ids();
  const skillBad = taskSkillProblem(
    draft as TaskDraft,
    (x) => ids.includes(x),
    (x) => enabled.includes(x),
    editId ? taskSkillId(d.tasks.get(editId)) : undefined,
  );
  if (skillBad) throw new UserError(skillBad);
  const t = d.tasks.save(
    profileId,
    threadId,
    draft as TaskDraft,
    editId,
    base && typeof base === 'object' ? (base as TaskDraft) : undefined,
  );
  d.onTasksChanged();
  d.log.info(editId ? '修改任務' : '新增任務');
  return t.id;
}

/** 新增或修改 Skill（帶 ID 是修改）：新增的在這個個人檔案啟用，其他個人檔案預設關閉（09 §17 決定 ④） */
export function saveSkill(d: ActionDeps, profileId: string, draft: unknown, id: unknown): string {
  if (!draft || typeof draft !== 'object') throw new UserError('Skill 的內容不正確');
  const editId = typeof id === 'string' && id ? id : undefined;
  // 參考檔沒給時由 SkillStore 補成空的
  const sid = d.skills.save(draft as SkillDraft, editId);
  if (!editId) d.cfg.setSkillEnabled(sid, true, profileId);
  d.onSkillsChanged();
  d.log.info(editId ? '修改 Skill' : '新增 Skill'); // 不記名稱和內容
  return sid;
}

/** 刪除 Skill（設定頁、對話裡的 skill_delete，UI-42）：所有個人檔案都不能再用；指定它的重複任務暫停（UI-40），單次、手動的到時候記失敗 */
export function deleteSkill(d: ActionDeps, sid: string): void {
  d.skills.delete(sid);
  d.cfg.removeSkillEverywhere(sid);
  d.tasks.pauseForSkill(sid);
  d.onTasksChanged();
  d.onSkillsChanged();
  d.log.info('刪除 Skill');
}
