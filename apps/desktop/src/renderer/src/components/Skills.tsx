// 設定頁「Skill」（第二版，10 §8、UI-06、07 §5.9 ②）：清單和啟用開關、新增和編輯、匯入確認；
// 編輯用 Skill 的表單（SkillForm，跟對話裡的「新增 Skill」卡共用，UI-26），這頁另外有參考檔和刪除；清單上缺 MCP 伺服器的標紅色「缺少 MCP」
// 所有個人檔案共用，開關只影響目前的個人檔案；新增的在目前的個人檔案自動啟用（09 §17 決定 ④）
import { useRef, useState } from 'react';
import { SKILL_LIMITS, type SkillDraft, type SkillSummary } from '@projecta/shared';
import { api, type AppState } from '../state';
import { useErr } from './useErr';
import { IcChev, IcFile, IcSkill, IcWarn } from './icons';
import { PageHead, SHARED, Switch } from './controls';
import { useSkills } from './useSkills';
import { McpMissingTag } from './McpNeeds';
import { useSkillForm } from './SkillForm';
import { Confirm } from './Alert';

const EMPTY: SkillDraft = { name: '', description: '', instructions: '', references: [] };

type Mode = { kind: 'list' } | { kind: 'edit'; id?: string; draft: SkillDraft; skipped?: number; dropped?: string[] };

export function SkillsPage({ s, onBack }: { s: AppState; onBack: () => void }) {
  // 換個人檔案時重讀（開關跟著個人檔案）
  const { list, err: loadErr, load } = useSkills([s.profile?.id]);
  const [mode, setMode] = useState<Mode>({ kind: 'list' });
  const { err: opErr, setErr, run } = useErr();
  const err = opErr || loadErr;
  /** 改完重讀：上一次的錯誤一起清掉 */
  const reload = () => {
    setErr('');
    load();
  };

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
          reload();
        }}
        onGoMcp={() => s.setView({ page: 'settings', cat: 'mcp' })}
      />
    );

  const open = (id: string) => void run(async () => setMode({ kind: 'edit', id, draft: await api.skills.get(id) }));
  const toggle = (sk: SkillSummary) =>
    void run(() => api.skills.setEnabled(sk.id, !sk.enabled)).then((ok) => ok && load());
  const pickImport = () =>
    void run(async () => {
      const r = await api.skills.pickImport();
      if (r) setMode({ kind: 'edit', draft: r.draft, skipped: r.skipped, dropped: r.dropped });
    });

  return (
    <>
      <PageHead
        back="對話"
        onBack={onBack}
        title="Skill"
        hint="可以重複使用的做法。所有個人檔案共用，開關只影響目前的個人檔案。"
      />
      <div className="group">
        {list?.map((sk) => (
          <div key={sk.id} className="gr row cap" onClick={() => open(sk.id)}>
            <IcSkill />
            <span className="lbl">
              {sk.name}
              {sk.imported && <span className="stag">匯入</span>}
              {sk.missingMcp.length > 0 && <McpMissingTag names={sk.missingMcp} />}
              <small className="one">
                {sk.missingMcp.length
                  ? '這個個人檔案缺少需要的 MCP 伺服器，助理不會用這個 Skill'
                  : sk.description.split('\n')[0]}
              </small>
            </span>
            <Switch on={sk.enabled} label="在這個個人檔案啟用" onChange={() => toggle(sk)} />
            <IcChev />
          </div>
        ))}
        <div className="gr link" onClick={() => setMode({ kind: 'edit', draft: EMPTY })}>
          新增 Skill…
        </div>
        <div className="gr link" onClick={pickImport}>
          <span className="lbl">
            匯入 Skill…<small>選一個 SKILL.md，同資料夾的文字檔會一起當參考檔</small>
          </span>
        </div>
      </div>
      {err && <p className="gnote err">{err}</p>}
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
  const { err, setErr, run } = useErr();
  const [askDel, setAskDel] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const isNew = !id;
  const imported = isNew && !!initial.importedFrom;

  const save = () =>
    void run(() => api.skills.save({ ...initial, ...form.fields, references }, id)).then((ok) => ok && onDone());
  // 參考檔：畫面讀文字（沙盒裡讀得到使用者選的檔案），存的時候 Main 再檢查一次
  const addRefs = async (files: FileList | null) => {
    if (!files) return;
    const add: SkillDraft['references'] = [];
    for (const f of [...files]) {
      if (!/\.(md|txt)$/i.test(f.name)) {
        setErr('參考檔只收 .md、.txt');
        continue;
      }
      const text = await f.text();
      if (text.length > SKILL_LIMITS.referenceText) {
        setErr(`參考檔「${f.name}」最多 ${SKILL_LIMITS.referenceText.toLocaleString()} 個字`);
        continue;
      }
      add.push({ file: f.name, text });
    }
    setReferences((rs) => [...rs.filter((r) => !add.some((x) => x.file === r.file)), ...add]);
  };

  return (
    <>
      <PageHead
        back="Skill"
        onBack={onDone}
        title={isNew ? (imported ? '匯入 Skill' : '新增 Skill') : initial.name}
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
                  <small className="over">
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
          <span className="lbl">
            加入參考檔…
            <small>
              範本、檢查清單等文字檔（.md、.txt），助理需要時才讀；最多 {SKILL_LIMITS.references} 個，每個最多{' '}
              {SKILL_LIMITS.referenceText.toLocaleString()} 字
            </small>
          </span>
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

      {err && <p className="gnote err">{err}</p>}
      <div className="frm">
        {!isNew && (
          <button className="btn txt del" onClick={() => setAskDel(true)}>
            刪除這個 Skill…
          </button>
        )}
        <button className="btn" onClick={onDone}>
          取消
        </button>
        <button className="btn pri" onClick={save}>
          {isNew ? (imported ? '匯入' : '新增') : '儲存'}
        </button>
      </div>
      <Confirm
        open={askDel}
        onClose={() => setAskDel(false)}
        title={`刪除「${initial.name}」？`}
        text="所有個人檔案都不能再用這個 Skill，無法復原。"
        onConfirm={() => id && run(() => api.skills.delete(id)).then((ok) => ok && onDone())}
      />
    </>
  );
}
