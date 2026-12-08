// MCP 伺服器執行工具時要你填資料（elicitation，技術驗證 45）：伺服器的表單 → 確認卡的欄位；使用者的回覆 → 給伺服器的答案
// 支援的欄位（MCP 規格的 PrimitiveSchemaDefinition）：文字（可有格式）、數字、整數、是否、單選（enum、oneOf）。
// 其他的（多選、網址模式、不認得的型別）整張表單不支援：回 null，呼叫的地方直接回「拒絕」，不跳一張填不完的卡
import type { InputField } from '@projecta/shared';
import type { Reply } from '@projecta/tools';

/** 伺服器給的（MCP 的 ElicitRequestParams；只看用得到的） */
interface ElicitParams {
  mode?: string;
  message?: unknown;
  requestedSchema?: { type?: unknown; properties?: unknown; required?: unknown };
}
/** 給伺服器的答案（MCP 的 ElicitResult） */
export type ElicitAnswer =
  { action: 'accept'; content: Record<string, string | number | boolean> } | { action: 'decline' | 'cancel' };

const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** 一個欄位；不支援的回 null */
function fieldOf(key: string, raw: unknown, required: boolean): InputField | null {
  const p = raw as Record<string, unknown> | null;
  if (!p || typeof p !== 'object') return null;
  const base = {
    key,
    title: str(p.title) || key,
    required,
    ...(str(p.description) ? { description: str(p.description) } : {}),
  };
  const type = p.type;
  if (type === 'boolean') return { ...base, type, ...(typeof p.default === 'boolean' ? { default: p.default } : {}) };
  if (type === 'number' || type === 'integer')
    return {
      ...base,
      type,
      ...(num(p.default) !== undefined ? { default: num(p.default) } : {}),
      ...(num(p.minimum) !== undefined ? { minimum: num(p.minimum) } : {}),
      ...(num(p.maximum) !== undefined ? { maximum: num(p.maximum) } : {}),
    };
  if (type !== 'string') return null;
  // 單選：oneOf（const＋title）或 enum（可以有舊的 enumNames）
  let options: { value: string; label: string }[] | undefined;
  if (Array.isArray(p.oneOf)) {
    options = p.oneOf.map((o: { const?: unknown; title?: unknown }) => ({
      value: String(o?.const ?? ''),
      label: str(o?.title) || String(o?.const ?? ''),
    }));
    if (options.some((o) => !o.value)) return null;
  } else if (Array.isArray(p.enum)) {
    const names = Array.isArray(p.enumNames) ? p.enumNames : [];
    options = p.enum.map((v: unknown, i: number) => ({ value: String(v), label: str(names[i]) || String(v) }));
  }
  return {
    ...base,
    type,
    ...(options ? { options } : {}),
    ...(str(p.default) !== undefined ? { default: str(p.default) } : {}),
    ...(num(p.minLength) !== undefined ? { minLength: num(p.minLength) } : {}),
    ...(num(p.maxLength) !== undefined ? { maxLength: num(p.maxLength) } : {}),
    ...(str(p.format) ? { format: str(p.format) } : {}),
  };
}

/** 伺服器的表單 → 確認卡的說明和欄位；網址模式或有不支援的欄位回 null */
export function formOf(params: unknown): { message: string; fields: InputField[] } | null {
  const p = params as ElicitParams | null;
  if (!p || (p.mode !== undefined && p.mode !== 'form')) return null;
  const schema = p.requestedSchema;
  const props = schema?.properties;
  if (!schema || typeof props !== 'object' || props === null) return null;
  const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
  const fields: InputField[] = [];
  for (const [key, raw] of Object.entries(props)) {
    const f = fieldOf(key, raw, required.includes(key));
    if (!f) return null;
    fields.push(f);
  }
  return { message: String(p.message ?? ''), fields };
}

/** 一個欄位的值（畫面送來的）→ 照欄位型別轉；不合的回 undefined */
function valueOf(f: InputField, v: unknown): string | number | boolean | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (f.type === 'boolean') return typeof v === 'boolean' ? v : undefined;
  if (f.type === 'number' || f.type === 'integer') {
    const n = typeof v === 'number' ? v : Number(v);
    if (!Number.isFinite(n) || (f.type === 'integer' && !Number.isInteger(n))) return undefined;
    if ((f.minimum !== undefined && n < f.minimum) || (f.maximum !== undefined && n > f.maximum)) return undefined;
    return n;
  }
  const s = String(v);
  if (f.options && !f.options.some((o) => o.value === s)) return undefined;
  if ((f.minLength !== undefined && s.length < f.minLength) || (f.maxLength !== undefined && s.length > f.maxLength))
    return undefined;
  return s;
}

/**
 * 使用者的回覆 → 給伺服器的答案：允許＝接受（只送表單裡的欄位，照型別轉）；拒絕＝decline；停止＝cancel。
 * 填的不合（必填的沒填、型別或範圍不對）當成拒絕，不送一半的資料
 */
export function answerOf(reply: Reply, fields: InputField[]): ElicitAnswer {
  if (reply.decision === 'stopped') return { action: 'cancel' };
  if (reply.decision === 'deny') return { action: 'decline' };
  const given = (reply.content ?? {}) as Record<string, unknown>;
  const content: Record<string, string | number | boolean> = {};
  for (const f of fields) {
    const raw = given[f.key];
    const v = valueOf(f, raw);
    if (v === undefined) {
      if (f.required || (raw !== undefined && raw !== null && raw !== '')) return { action: 'decline' };
      continue;
    }
    content[f.key] = v;
  }
  return { action: 'accept', content };
}
