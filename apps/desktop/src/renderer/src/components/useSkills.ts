// 讀 Skill 清單（設定頁、打 / 的清單、任務表單、新增 Skill 卡共用）：每次讀都順便更新步驟顯示用的中文名稱
// Skill 改了（設定頁、對話裡新增、修改、刪除、開關）Main 會通知，收到就重讀（全面檢查第二組 3）
import { useEffect, useState } from 'react';
import type { SkillSummary } from '@projecta/shared';
import { api } from '../state';
import { setSkillNames } from './toolText';
import { useErr } from './useErr';

/** list：還沒讀到是 null；deps 改變時重讀（例如換個人檔案） */
export function useSkills(deps: unknown[] = []) {
  const [list, setList] = useState<SkillSummary[] | null>(null);
  const { err, run } = useErr();
  const load = () =>
    void run(async () => {
      const l = await api.skills.list();
      setSkillNames(l.map((x) => ({ id: x.id, name: x.name })));
      setList(l);
    });
  useEffect(load, deps);
  useEffect(() => api.skills.onChanged(load), []);
  return { list, err, load };
}
