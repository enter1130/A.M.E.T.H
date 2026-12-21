import { describe, expect, it } from 'vitest';
import { isSkillReferenceFile, skillReferenceProblem } from './skills.js';

describe('Skill 參考檔', () => {
  it('只收 .md、.txt；SKILL.md 是做法本身，不收（設定頁和 Main 同一句，全面檢查 08F-30）', () => {
    expect(skillReferenceProblem('說明.md')).toBeNull();
    expect(skillReferenceProblem('notes.TXT')).toBeNull();
    expect(skillReferenceProblem('SKILL.md')).toBe('SKILL.md 是 Skill 的做法，不能當參考檔');
    expect(skillReferenceProblem('skill.MD')).toBe('SKILL.md 是 Skill 的做法，不能當參考檔');
    expect(skillReferenceProblem('run.py')).toBe('參考檔只收 .md、.txt');
    expect(isSkillReferenceFile('a.md')).toBe(true);
    expect(isSkillReferenceFile('SKILL.md')).toBe(false);
  });
});
