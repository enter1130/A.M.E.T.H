// 設定頁「Skill」（第二版，10 §8、UI-06、07 §5.9 ②）：清單和啟用開關、新增和編輯、匯入確認；
// 編輯用 Skill 的表單（SkillForm，跟對話裡的「新增 Skill」卡共用，UI-26），這頁另外有參考檔和刪除；清單上缺 MCP 伺服器的標紅色「缺少 MCP」
// 所有個人檔案共用，開關只影響目前的個人檔案；新增的在目前的個人檔案自動啟用（09 §17 決定 ④）
// 錯誤照 UI-35：一列的（開關、打開、匯入）在那一列下面；按「儲存」沒成功在按鈕左邊；改過沒存就離開先問
import { useEffect, useRef, useState } from 'react';
import {
  SKILL_LIMITS,
  skillReferenceProblem,
  skillUsageText,
  type SkillDraft,
  type SkillSummary,
} from '@projecta/shared';
import { api, type AppState } from '../state';
import { useErr, useRowErrs } from './useErr';
import { IcChev, IcFile, IcSkill, IcWarn } from './icons';
import { FormActions, Lbl, LoadFailRow, PAGE_HINT, PageHead, SHARED, Switch } from './controls';
import { useSkills } from './useSkills';
import { McpMissingTag } from './McpNeeds';
import { useSkillForm } from './SkillForm';
import { Confirm } from './Alert';
import { leave, useEditing } from './leave';

const EMPTY: SkillDraft = { name: '', description: '', instructions: '', references: [] };

type Mode = { kind: 'list' } | { kind: 'edit'; id?: string; draft: SkillDraft; skipped?: number; dropped?: string[] };

export function SkillsPage({ s, onBack }: { s: AppState; onBack: () => void }) {
  // 換個人檔案時重讀（開關跟著個人檔案）
  const { list, err: loadErr, load } = useSkills([s.profile?.id]);
  const [mode, setMode] = useState<Mode>({ kind: 'list' });
  const rows = useRowErrs();

  if (mode.kind === 'edit')
    return (
      <SkillEditor
        key={mode.id ?? 'new'}
        id={mode.id}
        initial={mode.draft}
        skipped={mode.skipped}
        dropped={mode.dropped}
        onDone={() => {
          setMode({ kind: 'list' });
          load();
        }}
        onGoMcp={() => s.setView({ page: 'settings', cat: 'mcp' })}
      />
    );

  const open = (id: string) =>
    void rows.run(id, async () => setMode({ kind: 'edit', id, draft: await api.skills.get(id) }));
  const toggle = (sk: SkillSummary) =>
    void rows.run(sk.id, () => api.skills.setEnabled(sk.id, !sk.enabled)).then((ok) => ok && load());
  const pickImport = () =>
    void rows.run('import', async () => {
      const r = await api.skills.pickImport();
      if (r) setMode({ kind: 'edit', draft: r.draft, skipped: r.skipped, dropped: r.dropped });
    });

  return (
    <>
      <PageHead back="對話" onBack={onBack} title="Skill" hint={PAGE_HINT.skills} />
      <div className="group">
        {!list && loadErr && <LoadFailRow what="Skill" err={loadErr} onRetry={load} />}
        {list?.length === 0 && (
          <div className="gr">
            <span className="lbl val">還沒有 Skill</span>
          </div>
        )}
        {list?.map((sk) => (
          <div key={sk.id} className="gr row cap" onClick={() => open(sk.id)}>
            <IcSkill />
            <span className="lbl">
              {sk.name}
              {sk.imported && <span className="stag">匯入</span>}
              {sk.missingMcp.length > 0 && <McpMissingTag list={sk.missingMcp} />}
              {rows.of(sk.id) ? (
                <small className="err">{rows.of(sk.id)}</small>
              ) : (
                <small className="one">
                  {sk.missingMcp.length
                    ? '需要的 MCP 伺服器現在用不了，助理不會用這個 Skill'
                    : sk.description.split('\n')[0]}
                </small>
              )}
            </span>
            <Switch on={sk.enabled} label="在這個個人檔案啟用" onChange={() => toggle(sk)} />
            <IcChev />
          </div>
        ))}
        <div className="gr link" onClick={() => setMode({ kind: 'edit', draft: EMPTY })}>
          新增 Skill…
        </div>
        <div className="gr link" onClick={pickImport}>
          <Lbl err={rows.of('import')} note="選一個 SKILL.md，同資料夾的文字檔會一起當參考檔">
            匯入 Skill…
          </Lbl>
        </div>
      </div>
    </>
  );
}

function SkillEditor({
  id,
  initial,
  skipped,
  dropped,
  onDone,
  onGoMcp,
}: {
  id?: string;
  initial: SkillDraft;
  skipped?: number;
  dropped?: string[];
  onDone: () => void;
  onGoMcp: () => void;
}) {
  const form = useSkillForm(initial, { id, onGoMcp });
  // 參考檔只在設定頁（對話裡的卡片沒有，存好後到這裡加）
  const [references, setReferences] = useState(() => [...initial.references]);
  // 讀檔要等：讀完時用畫面上最新的清單合（讀的時候刪掉或又加的不會被蓋掉）
  const latestRefs = useRef(references);
  useEffect(() => {
    latestRefs.current = references;
  }, [references]);
  /** 加不進來的參考檔：原因在「加入參考檔…」那一列下面 */
  const [refErr, setRefErr] = useState('');
  const saving = useErr();
  /** 刪除的確認：指定它的任務（打開時才讀，UI-40） */
  const [askDel, setAskDel] = useState<{ tasks: string[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const isNew = !id;
  const imported = isNew && !!initial.importedFrom;
  const title = isNew ? (imported ? '匯入 Skill' : '新增 Skill') : initial.name;
  const draft = { ...initial, ...form.fields, references };
  const tooLong = references.some((r) => r.text.length > SKILL_LIMITS.referenceText);
  useEditing(JSON.stringify([form.fields, references]) !== JSON.stringify([pick(initial), initial.references]), title);

  const save = () => void saving.run(() => api.skills.save(draft, id)).then((ok) => ok && onDone());
  // 參考檔：畫面讀文字（沙盒裡讀得到使用者選的檔案），存的時候 Main 再檢查一次
  const addRefs = async (files: FileList | null) => {
    if (!files) return;
    setRefErr('');
    const add: SkillDraft['references'] = [];
    for (const f of [...files]) {
      const bad = skillReferenceProblem(f.name);
      if (bad) {
        setRefErr(bad);
        continue;
      }
      const text = await f.text();
      if (text.length > SKILL_LIMITS.referenceText) {
        setRefErr(`參考檔「${f.name}」最多 ${SKILL_LIMITS.referenceText.toLocaleString()} 個字`);
        continue;
      }
      add.push({ file: f.name, text });
    }
    // 檔名不分大小寫（Windows 上是同一個檔，Main 存的時候也這樣比）：同名的換成新的；超過上限的先說，不等按儲存才失敗
    const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
    const merged = [...latestRefs.current.filter((r) => !add.some((x) => same(x.file, r.file))), ...add];
    const over = merged.slice(SKILL_LIMITS.references);
    if (over.length)
      setRefErr(
        `參考檔最多 ${SKILL_LIMITS.references} 個，這 ${over.length} 個沒有加入：${over.map((r) => r.file).join('、')}`,
      );
    setReferences(merged.slice(0, SKILL_LIMITS.references));
  };

  return (
    <>
      <PageHead
        back="Skill"
        onBack={() => leave(onDone)}
        title={title}
        hint={imported ? `從 ${initial.importedFrom} 讀入，確認後再匯入。` : SHARED}
      />
      {!!skipped && (
        <div className="warn">
          <IcWarn />
          略過 {skipped} 個不是文字檔的檔案（例如程式腳本）：腳本不會匯入、也不會執行，助理只會讀做法和參考檔。
        </div>
      )}
      {!!dropped?.length && (
        <div className="warn">
          <IcWarn />
          參考檔最多 {SKILL_LIMITS.references} 個，這 {dropped.length} 個沒有帶入：{dropped.join('、')}
        </div>
      )}
      {form.el}

      <div className="gtitle">參考檔</div>
      <div className="group">
        {references.length ? (
          references.map((r) => (
            <div key={r.file} className="gr cap">
              <IcFile />
              <span className="lbl">
                {r.file}
                {r.text.length > SKILL_LIMITS.referenceText ? (
                  <small className="err">
                    {r.text.length.toLocaleString()} 字，超過 {SKILL_LIMITS.referenceText.toLocaleString()} 字，請移除
                  </small>
                ) : (
                  <small>{r.text.length.toLocaleString()} 字</small>
                )}
              </span>
              <button className="act" onClick={() => setReferences(references.filter((x) => x !== r))}>
                移除
              </button>
            </div>
          ))
        ) : (
          <div className="gr">
            <span className="lbl val">沒有參考檔</span>
          </div>
        )}
        <div className="gr link" onClick={() => fileRef.current?.click()}>
          <Lbl
            err={refErr}
            note={`範本、檢查清單等文字檔（.md、.txt），助理需要時才讀；最多 ${SKILL_LIMITS.references} 個，每個最多 ${SKILL_LIMITS.referenceText.toLocaleString()} 字`}
          >
            加入參考檔…
          </Lbl>
        </div>
        <input
          ref={fileRef}
          type="file"
          accept=".md,.txt"
          multiple
          hidden
          onChange={(e) => {
            void addRefs(e.target.files);
            e.target.value = '';
          }}
        />
      </div>

      <FormActions
        {...(isNew
          ? {}
          : {
              del: {
                label: '刪除這個 Skill…',
                onClick: () => void saving.run(async () => setAskDel(await api.skills.usage(id))),
              },
            })}
        err={saving.err}
        busy={saving.busy}
        can={!form.problem && !tooLong}
        save={isNew ? (imported ? '匯入' : '新增') : '儲存'}
        onCancel={onDone}
        onSave={save}
      />
      <Confirm
        open={!!askDel}
        onClose={() => setAskDel(null)}
        title={`刪除「${initial.name}」？`}
        text={'所有個人檔案都不能再用這個 Skill，無法復原。' + skillUsageText(askDel?.tasks ?? [])}
        onConfirm={() => id && saving.run(() => api.skills.delete(id)).then((ok) => ok && onDone())}
      />
    </>
  );
}

/** 表單一開始的值（跟 useSkillForm 的 fields 同樣的欄位）：比對有沒有改過 */
const pick = (d: SkillDraft) => ({
  name: d.name,
  description: d.description,
  instructions: d.instructions,
  mcp: d.mcp ?? [],
});
