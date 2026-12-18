// Skill 的存放（第二版，09 §17 步驟 2）：SKILL.md 讀寫、檢查、匯入、刪除；存好的 Mastra 讀得到
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { resolveAgentSkills } from '@mastra/core/skills';
import type { SkillDraft } from '@projecta/shared';
import { SkillStore } from './skills.js';

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'skills-'));
  dirs.push(d);
  return d;
};

const weekly: SkillDraft = {
  name: '整理週報',
  description: '使用者要寫週報、整理這週做了什麼時使用：照三段整理',
  instructions: '# 整理週報\n1. 依「本週完成」「進行中」「下週計畫」三段整理。',
  references: [{ file: '範本.md', text: '## 本週完成\n- …' }],
};

describe('Skill 的存放', () => {
  it('新增：自動產生內部名稱、寫 SKILL.md 和參考檔；讀回來一樣', () => {
    const s = new SkillStore(tmp());
    const id = s.save(weekly);
    expect(id).toMatch(/^skill-[0-9a-f]{4}$/);
    const d = s.get(id);
    expect(d).toMatchObject({ id, name: '整理週報', description: weekly.description });
    expect(d.instructions).toBe(weekly.instructions);
    expect(d.references).toEqual(weekly.references);
    expect(s.list().map((x) => x.id)).toEqual([id]);
  });

  it('存好的 Mastra 讀得到（原生的 skills 用路徑）：名稱、描述、做法', async () => {
    const s = new SkillStore(tmp());
    const id = s.save(weekly);
    const ws = resolveAgentSkills(s.paths([id]));
    const list = await ws.list();
    expect(list.map((x) => x.name)).toEqual([id]);
    const full = await ws.get(list[0]!.path ?? id);
    expect(full?.instructions).toContain('本週完成');
  });

  it('需要的 MCP 伺服器（07 §5.9 ⑤）：存在標準的 compatibility，讀回來一樣，Mastra 也讀得到；沒選就不寫', async () => {
    const s = new SkillStore(tmp());
    const mcp = [
      { id: 'srv-1', name: 'Playwright' },
      { id: 'srv-2', name: 'Brave Search' },
    ];
    const id = s.save({ ...weekly, mcp: [...mcp, { id: 'srv-1', name: '重複的' }, { id: ' ', name: 'x' }] });
    expect(s.get(id).mcp).toEqual(mcp);
    const [meta] = await resolveAgentSkills(s.paths([id])).list();
    expect(meta?.compatibility).toEqual({ mcp });
    // 拿掉全部：SKILL.md 不留 compatibility
    s.save({ ...weekly, mcp: [] }, id);
    expect(s.get(id).mcp).toEqual([]);
    expect(fs.readFileSync(path.join(s.paths([id])[0]!, 'SKILL.md'), 'utf8')).not.toContain('compatibility');
  });

  it('compatibility 看不懂的格式當作沒有（別的 App 做的 SKILL.md 照樣讀得進來）；匯入時照 SKILL.md 裡的', () => {
    const dir = tmp();
    const mk = (compat: string) => {
      const d = fs.mkdtempSync(path.join(dir, 'imp-'));
      fs.writeFileSync(path.join(d, 'SKILL.md'), `---\nname: my-skill\ndescription: "測試"\n${compat}---\n\n做法\n`);
      return path.join(d, 'SKILL.md');
    };
    const s = new SkillStore(tmp());
    expect(s.readImport(mk('compatibility: "Requires a browser"\n')).draft.mcp).toEqual([]);
    expect(s.readImport(mk('compatibility: {"mcp": "playwright"}\n')).draft.mcp).toEqual([]);
    expect(
      s.readImport(mk('compatibility: {"mcp": [{"id": "a", "name": "A"}, {"name": "沒有 id"}]}\n')).draft.mcp,
    ).toEqual([{ id: 'a', name: 'A' }]);
  });

  it('修改：參考檔照新的清單，多的刪掉', () => {
    const s = new SkillStore(tmp());
    const id = s.save(weekly);
    s.save({ ...weekly, name: '週報', references: [{ file: '注意.txt', text: '不要寫太長' }] }, id);
    const d = s.get(id);
    expect(d.name).toBe('週報');
    expect(d.references).toEqual([{ file: '注意.txt', text: '不要寫太長' }]);
  });

  it('名稱不能跟別的 Skill 一樣（UI-35）；修改自己不算', () => {
    const s = new SkillStore(tmp());
    const id = s.save(weekly);
    expect(() => s.save(weekly)).toThrow(`已經有叫「${weekly.name}」的 Skill`);
    expect(() => s.save(weekly, id)).not.toThrow();
    expect(s.list()).toHaveLength(1);
  });

  it('檢查：名稱、什麼時候用、做法不能空白；參考檔只收 .md、.txt', () => {
    const s = new SkillStore(tmp());
    expect(() => s.save({ ...weekly, name: ' ' })).toThrow('名稱不能空白');
    expect(() => s.save({ ...weekly, name: 'x'.repeat(21) })).toThrow('名稱最多 20 個字');
    expect(() => s.save({ ...weekly, description: '' })).toThrow('什麼時候用');
    expect(() => s.save({ ...weekly, instructions: '' })).toThrow('請填做法');
    expect(() => s.save({ ...weekly, references: [{ file: 'run.ps1', text: 'x' }] })).toThrow('只收 .md、.txt');
    expect(() => s.save({ ...weekly, instructions: 'x'.repeat(30_001) })).toThrow('做法最多 30,000 個字');
    // 2026-12-04 加大：2 萬多字的做法存得進去
    expect(() => s.save({ ...weekly, instructions: 'x'.repeat(21_588) })).not.toThrow();
  });

  it('匯入：參考檔超過 30 個列出沒帶入的；超過字數的不截斷，存的時候擋下（2026-12-04）', () => {
    const src = path.join(tmp(), 'audit');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'SKILL.md'), '---\nname: audit\ndescription: Use when auditing\n---\n\nAudit.\n');
    for (let i = 1; i <= 32; i++) fs.writeFileSync(path.join(src, `R${String(i).padStart(2, '0')}.md`), 'ref');
    const s = new SkillStore(tmp());
    const r = s.readImport(path.join(src, 'SKILL.md'));
    expect(r.draft.references).toHaveLength(30);
    expect(r.dropped).toEqual(['R31.md', 'R32.md']);
    expect(r.skipped).toBe(0);

    fs.rmSync(path.join(src, 'R31.md'));
    fs.rmSync(path.join(src, 'R32.md'));
    fs.writeFileSync(path.join(src, 'R01.md'), 'y'.repeat(30_005));
    const big = s.readImport(path.join(src, 'SKILL.md'));
    expect(big.draft.references[0]!.text).toHaveLength(30_005);
    expect(() => s.save(big.draft)).toThrow('參考檔「R01.md」最多 30,000 個字');
  });

  it('匯入：讀 SKILL.md 和同資料夾的 .md、.txt；腳本不帶（決定 ⑤）；原本的名稱當中文名稱', () => {
    const src = path.join(tmp(), 'pdf-review');
    fs.mkdirSync(src);
    fs.writeFileSync(
      path.join(src, 'SKILL.md'),
      '---\nname: pdf-review\ndescription: Use when reviewing PDFs\n---\n\nRead the PDF first.\n',
    );
    fs.writeFileSync(path.join(src, 'checklist.md'), '- page numbers');
    fs.writeFileSync(path.join(src, 'run.py'), 'print(1)');
    fs.writeFileSync(path.join(src, 'helper.sh'), 'echo');
    const s = new SkillStore(tmp());
    const { draft, skipped } = s.readImport(path.join(src, 'SKILL.md'));
    expect(draft).toMatchObject({
      name: 'pdf-review',
      description: 'Use when reviewing PDFs',
      importedFrom: 'pdf-review',
    });
    expect(draft.references.map((r) => r.file)).toEqual(['checklist.md']);
    expect(skipped).toBe(2);
    const id = s.save(draft);
    expect(s.get(id).importedFrom).toBe('pdf-review');
    expect(() => s.readImport(path.join(src, 'checklist.md'))).toThrow('請選 SKILL.md');
  });

  it('刪除；不合格式的內部名稱一律找不到（不能用 ../ 跑到別的資料夾）', () => {
    const s = new SkillStore(tmp());
    const id = s.save(weekly);
    s.delete(id);
    expect(s.list()).toEqual([]);
    // 刪過的再刪一次：說找不到（UI-35：刪不存在的每一種都一樣）
    expect(() => s.delete(id)).toThrow('找不到這個 Skill');
    expect(() => s.get('../secrets')).toThrow('找不到這個 Skill');
    expect(s.paths(['../x', id])).toEqual([]);
  });
});
