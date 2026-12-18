// 測試用：放在記憶體裡的對話 metadata（approval.ts 的 ThreadStore），行為跟 Mastra 的一樣：metadata 是合併、不是取代
import type { ThreadStore } from '../approval.js';

export function memoryThreads(ids: readonly string[] = ['t']): ThreadStore {
  const threads = new Map(ids.map((id) => [id, { title: '', metadata: {} as Record<string, unknown> }]));
  return {
    getThreadById: async ({ threadId }) => threads.get(threadId) ?? null,
    updateThread: async ({ id, title, metadata }) => {
      const t = threads.get(id);
      if (t) threads.set(id, { title, metadata: { ...t.metadata, ...metadata } });
    },
  };
}
