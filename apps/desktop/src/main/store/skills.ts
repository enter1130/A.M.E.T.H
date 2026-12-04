// Skill 的存放（第二版，07 §5.9 ②、09 §17 步驟 2）：userData/skills/<內部名稱>/SKILL.md＋參考檔
// SKILL.md 用標準格式（Mastra 原生讀取）；讀取和檢查用 Mastra 的 validateSkillContent，跟載入時同一套規則
// 中文名稱、欄位定義、匯入來源放在 frontmatter 的 metadata；寫入時用 JSON 寫進 YAML（YAML 本來就接受）
// 需要的 MCP 伺服器放在標準的 compatibility（{ mcp: [{ id, name }] }，07 §5.9 ⑤；Mastra 照原樣讀得到，技術驗證 24）
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateSkillContent } from '@mastra/core/skills';
import {
  isSkillReferenceFile,
  SKILL_FIELD_TYPES,
  SKILL_LIMITS,
  type SkillDetail,
  type SkillDraft,
  type SkillField,
  type SkillMcpNeed,
  type SkillReference,
} from '@projecta/shared';
import { UserError } from './config.js';

/** 內部名稱：skill- 加 4 個十六進位字（Mastra 規定小寫英文、數字、連字號，資料夾名稱要一樣） */
const ID_RE = /^skill-[0-9a-f]{4,8}$/;

/** SKILL.md 的內容 */
export function buildSkillMd(id: string, d: SkillDraft): string {
  const metadata = {
    displayName: d.name,
    ...(d.fields.length ? { fields: d.fields } : {}),
    ...(d.importedFrom ? { importedFrom: d.importedFrom } : {}),
  };
  const compatibility = d.mcp?.length ? `compatibility: ${JSON.stringify({ mcp: d.mcp })}\n` : '';
  return `---\nname: ${id}\ndescription: ${JSON.stringify(d.description)}\n${compatibility}metadata: ${JSON.stringify(metadata)}\n---\n\n${d.instructions.trim()}\n`;
}

/** compatibility 裡需要的 MCP 伺服器；看不懂的格式當作沒有（不擋，07 §5.9 ⑤）。ID 重複的只留一個 */
export function mcpNeedsOf(compatibility: unknown): SkillMcpNeed[] {
  const list = (compatibility as { mcp?: unknown } | null | undefined)?.mcp;
  if (!Array.isArray(list)) return [];
  const out: SkillMcpNeed[] = [];
  for (const x of list) {
    const id = typeof x?.id === 'string' ? x.id.trim() : '';
    const name = typeof x?.name === 'string' ? x.name.trim() : '';
    if (id && name && !out.some((o) => o.id === id)) out.push({ id, name });
  }
  return out.slice(0, SKILL_LIMITS.mcp);
}

/** 整理、檢查使用者填的內容（錯誤訊息給畫面看） */
function clean(d: SkillDraft): SkillDraft {
  const name = String(d.name ?? '').trim();
  const description = String(d.description ?? '').trim();
  const instructions = String(d.instructions ?? '').trim();
  if (!name) throw new UserError('請填 Skill 的名稱');
  if (name.length > SKILL_LIMITS.name) throw new UserError(`名稱最多 ${SKILL_LIMITS.name} 個字`);
  if (!description) throw new UserError('請填「什麼時候用」：助理靠這段判斷要不要用這個 Skill');
  if (description.length > SKILL_LIMITS.description)
    throw new UserError(`「什麼時候用」最多 ${SKILL_LIMITS.description.toLocaleString()} 個字`);
  if (!instructions) throw new UserError('請填做法');
  if (instructions.length > SKILL_LIMITS.instructions)
    throw new UserError(`做法最多 ${SKILL_LIMITS.instructions.toLocaleString()} 個字`);
  const fields = (Array.isArray(d.fields) ? d.fields : []).slice(0, SKILL_LIMITS.fields).map((f): SkillField => {
    const label = String(f?.label ?? '')
      .trim()
      .slice(0, SKILL_LIMITS.fieldLabel);
    if (!label) throw new UserError('欄位要有名稱');
    const type = SKILL_FIELD_TYPES.includes(f?.type) ? f.type : 'text';
    const options =
      type === 'select'
        ? [...new Set((f.options ?? []).map((o) => String(o).trim()).filter(Boolean))].slice(0, SKILL_LIMITS.options)
        : undefined;
    if (type === 'select' && !options?.length) throw new UserError(`欄位「${label}」是選項，至少要有一個選項`);
    return { label, type, required: f?.required === true, ...(options ? { options } : {}) };
  });
  if (new Set(fields.map((f) => f.label)).size !== fields.length) throw new UserError('欄位名稱不能重複');
  const refs = Array.isArray(d.references) ? d.references : [];
  if (refs.length > SKILL_LIMITS.references) throw new UserError(`參考檔最多 ${SKILL_LIMITS.references} 個`);
  const references = refs.map((r): SkillReference => {
    const file = path.basename(String(r?.file ?? '').trim());
    if (!file || !isSkillReferenceFile(file)) throw new UserError('參考檔只收 .md、.txt');
    const text = String(r?.text ?? '');
    if (text.length > SKILL_LIMITS.referenceText)
      throw new UserError(`參考檔「${file}」最多 ${SKILL_LIMITS.referenceText.toLocaleString()} 個字`);
    return { file, text };
  });
  if (new Set(references.map((r) => r.file.toLowerCase())).size !== references.length)
    throw new UserError('參考檔的檔名不能重複');
  return {
    name,
    description,
    instructions,
    fields,
    references,
    mcp: mcpNeedsOf({ mcp: d.mcp }),
    ...(d.importedFrom ? { importedFrom: d.importedFrom } : {}),
  };
}

/** 讀 SKILL.md（Mastra 的規則）→ 內容；不是有效的 SKILL.md 丟錯 */
function parse(content: string, dirName?: string): Omit<SkillDraft, 'references'> & { rawName: string } {
  const r = validateSkillContent({ content, ...(dirName ? { directoryName: dirName } : {}) });
  if (!r.metadata || r.instructions === undefined) throw new UserError('這不是有效的 SKILL.md：讀不到開頭的設定');
  const m = (r.metadata.metadata ?? {}) as { displayName?: unknown; fields?: unknown; importedFrom?: unknown };
  const rawName = String(r.metadata.name ?? '');
  return {
    rawName,
    name: typeof m.displayName === 'string' && m.displayName.trim() ? m.displayName.trim() : rawName,
    description: String(r.metadata.description ?? ''),
    instructions: r.instructions,
    fields: Array.isArray(m.fields) ? (m.fields as SkillField[]) : [],
    mcp: mcpNeedsOf(r.metadata.compatibility),
    ...(typeof m.importedFrom === 'string' ? { importedFrom: m.importedFrom } : {}),
  };
}

export class SkillStore {
  constructor(private readonly dir: string) {}

  private dirOf(id: string): string {
    if (!ID_RE.test(id)) throw new UserError('找不到這個 Skill');
    return path.join(this.dir, id);
  }

  /** 所有 Skill 的內部名稱（有 SKILL.md 的資料夾） */
  ids(): string[] {
    if (!fs.existsSync(this.dir)) return [];
    return fs
      .readdirSync(this.dir)
      .filter((f) => ID_RE.test(f) && fs.existsSync(path.join(this.dir, f, 'SKILL.md')))
      .sort();
  }

  get(id: string): SkillDetail {
    const dir = this.dirOf(id);
    const file = path.join(dir, 'SKILL.md');
    if (!fs.existsSync(file)) throw new UserError('找不到這個 Skill');
    const p = parse(fs.readFileSync(file, 'utf8'), id);
    const references = fs
      .readdirSync(dir)
      .filter(isSkillReferenceFile)
      .sort()
      .map((f) => ({ file: f, text: fs.readFileSync(path.join(dir, f), 'utf8') }));
    const { rawName: _raw, ...rest } = p;
    return { id, ...rest, references };
  }

  list(): SkillDetail[] {
    return this.ids().flatMap((id) => {
      try {
        return [this.get(id)];
      } catch {
        return []; // 壞掉的 SKILL.md 不擋住整個清單
      }
    });
  }

  /** 新增（沒給 id）或修改；回傳內部名稱。寫完用 Mastra 的規則再檢查一次 */
  save(draft: SkillDraft, id?: string): string {
    const d = clean(draft);
    let sid = id;
    if (sid) {
      if (!fs.existsSync(path.join(this.dirOf(sid), 'SKILL.md'))) throw new UserError('找不到這個 Skill');
    } else {
      do sid = `skill-${crypto.randomBytes(2).toString('hex')}`;
      while (fs.existsSync(path.join(this.dir, sid)));
    }
    const content = buildSkillMd(sid, d);
    const v = validateSkillContent({ content, directoryName: sid });
    if (!v.valid) throw new UserError(`Skill 的內容不正確：${v.errors.join('；')}`);
    const dir = this.dirOf(sid);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'), content);
    // 參考檔：照這次的清單，多的刪掉
    const keep = new Set(d.references.map((r) => r.file.toLowerCase()));
    for (const f of fs.readdirSync(dir))
      if (isSkillReferenceFile(f) && !keep.has(f.toLowerCase())) fs.rmSync(path.join(dir, f));
    for (const r of d.references) fs.writeFileSync(path.join(dir, r.file), r.text);
    return sid;
  }

  delete(id: string): void {
    fs.rmSync(this.dirOf(id), { recursive: true, force: true });
  }

  /**
   * 匯入（決定 ⑤）：讀使用者選的 SKILL.md 和同資料夾的 .md、.txt 當參考檔；腳本和其他檔案不帶。
   * 回傳草稿給畫面確認（可以改），按「匯入」才用 save 存
   */
  readImport(file: string): { draft: SkillDraft; skipped: number; dropped: string[] } {
    if (!/^skill\.md$/i.test(path.basename(file))) throw new UserError('請選 SKILL.md');
    const content = fs.readFileSync(file, 'utf8');
    const p = parse(content);
    const dir = path.dirname(file);
    /** 不是文字檔（腳本等）：不帶 */
    let skipped = 0;
    /** 參考檔超過個數上限的：列出檔名，畫面提示（不默默丟掉） */
    const dropped: string[] = [];
    const references: SkillReference[] = [];
    for (const f of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, f);
      if (/^skill\.md$/i.test(f) || !fs.statSync(full).isFile()) continue;
      if (!isSkillReferenceFile(f)) {
        skipped++;
        continue;
      }
      if (references.length >= SKILL_LIMITS.references) {
        dropped.push(f);
        continue;
      }
      // 超過字數的不截斷：原樣帶進編輯頁標紅，使用者自己決定移除（存的時候 save 會擋）
      references.push({ file: f, text: fs.readFileSync(full, 'utf8') });
    }
    const { rawName: _raw, importedFrom: _from, ...rest } = p;
    return {
      draft: { ...rest, name: rest.name.slice(0, SKILL_LIMITS.name), references, importedFrom: path.basename(dir) },
      skipped,
      dropped,
    };
  }

  /** 給 Agent 的路徑（只有存在的） */
  paths(ids: readonly string[]): string[] {
    return ids
      .filter((id) => ID_RE.test(id) && fs.existsSync(path.join(this.dir, id, 'SKILL.md')))
      .map((id) => path.join(this.dir, id));
  }
}
