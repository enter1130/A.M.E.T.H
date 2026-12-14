// LLM 提供者的存檔、選模型（設定頁和第一次使用共用，06、10 §4.2）
import { isCustomKind, OLLAMA_DEFAULT_URL } from '@projecta/shared';
import { api } from './state';

/** 存提供者：本機 / 自訂的網址空白用 Ollama 的預設；有填 API Key 一起存。回傳提供者的 ID */
export async function saveProvider(o: {
  id?: string | null;
  kind: string;
  name: string;
  url?: string;
  key?: string;
}): Promise<string> {
  const id = await api.providers.save({
    ...(o.id ? { id: o.id } : {}),
    kind: o.kind,
    name: o.name,
    ...(isCustomKind(o.kind) ? { url: (o.url ?? '').trim() || (o.kind === 'ollama' ? OLLAMA_DEFAULT_URL : '') } : {}),
  });
  if (o.key?.trim()) await api.providers.setApiKey(id, o.key.trim());
  return id;
}

/** 換模型：兩個開關重設成新模型的預設值（看圖片支援就開，深度思考關） */
export const chooseModel = (providerId: string, model: string, cap?: { vision?: string }) =>
  api.providers.setModel({ providerId, model, vision: cap?.vision === 'yes', reasoning: false });
