// 讀任務清單（目前個人檔案的；打 / 的清單用）：每次讀都順便更新步驟顯示用的任務名稱（修改、刪除任務那一步是哪一筆）
// 任務改了 Main 會通知，收到就重讀；deps 改變時也重讀（換個人檔案，跟 useSkills 同一種做法）
import { useEffect, useState } from 'react';
import type { TaskInfo } from '@projecta/shared';
import { api } from '../state';
import { setTaskNames } from './toolText';
import { useErr } from './useErr';

/** list：還沒讀到是 null；deps 改變時重讀（例如換個人檔案） */
export function useTasks(deps: unknown[] = []) {
  const [list, setList] = useState<TaskInfo[] | null>(null);
  const { err, run } = useErr();
  const load = () =>
    void run(async () => {
      const l = await api.tasks.list();
      setTaskNames(l.map(({ task: t }) => ({ id: t.id, name: t.name })));
      setList(l);
    });
  useEffect(load, deps);
  useEffect(() => api.tasks.onChanged(load), []);
  return { list, err, load };
}
