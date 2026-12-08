// 設定頁「Skill」（第二版，10 §8、UI-06、07 §5.9 ②）：清單和啟用開關、新增和編輯、匯入確認；
// 需要的 MCP 伺服器（07 §5.9 ⑤、UI-11）：編輯時選，清單上缺的標紅色「缺少 MCP」
// 所有個人檔案共用，開關只影響目前的個人檔案；新增的在目前的個人檔案自動啟用（09 §17 決定 ④）
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  SKILL_FIELD_TYPES,
  SKILL_LIMITS,
  type SkillDraft,
  type SkillField,
  type SkillFieldType,
  type SkillSummary,
} from '@projecta/shared';
import { api, type AppState } from '../state';
import { IcBack, IcChev, IcDoc, IcSkill, IcWarn } from './icons';
import { McpMissingTag, McpNeedRows } from './McpNeeds';

const TYPE_TEXT: Record<SkillFieldType, string> = {
  text: '一行文字',
  multiline: '多行文字',
  date: '日期',
  select: '選項',
  folder: '資料夾',
};
const EMPTY: SkillDraft = { name: '', description: '', instructions: '', fields: [], references: [] };

type Mode = { kind: 'list' } | { kind: 'edit'; id?: string; draft: SkillDraft; skipped?: number; dropped?: string[] };

export function SkillsPage({ s, back }: { s: AppState; back: React.ReactNode }) {
  const [list, setList] = useState<SkillSummary[] | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: 'list' });
  const [err, setErr] = useState('');
  const load = () =>
    void api.skills.list().then(
      (l) => {
        setList(l);
        setErr('');
      },
      (e: Error) => setErr(e.message),
    );
  // 換個人檔案時重讀（開關跟著個人檔案）
  useEffect(load, [s.profile?.id]);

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
    void api.skills.get(id).then(
      (d) => setMode({ kind: 'edit', id, draft: d }),
      (e: Error) => setErr(e.message),
    );
  const toggle = (sk: SkillSummary) =>
    void api.skills.setEnabled(sk.id, !sk.enabled).then(load, (e: Error) => setErr(e.message));
  const pickImport = () =>
    void api.skills.pickImport().then(
      (r) => r && setMode({ kind: 'edit', draft: r.draft, skipped: r.skipped, dropped: r.dropped }),
      (e: Error) => setErr(e.message),
    );

  return (
    <>
      {back}
      <h3>Skill</h3>
      <p className="hint">可以重複使用的做法。所有個人檔案共用，開關只影響目前的個人檔案。</p>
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
            <button
              className={'switch' + (sk.enabled ? ' on' : '')}
              aria-label="在這個個人檔案啟用"
              aria-pressed={sk.enabled}
              onClick={(e) => {
                e.stopPropagation();
                toggle(sk);
              }}
            />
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
  const [d, setD] = useState<SkillDraft>(() => ({
    ...initial,
    fields: initial.fields.map((f) => ({ ...f })),
    references: [...initial.references],
  }));
  const [err, setErr] = useState('');
  const [askDel, setAskDel] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const isNew = !id;
  const imported = isNew && !!initial.importedFrom;
  const set = (u: Partial<SkillDraft>) => setD((x) => ({ ...x, ...u }));
  const setField = (i: number, u: Partial<SkillField>) =>
    set({ fields: d.fields.map((f, j) => (j === i ? { ...f, ...u } : f)) });

  const save = () => void api.skills.save(d, id).then(onDone, (e: Error) => setErr(e.message));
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
    set({ references: [...d.references.filter((r) => !add.some((a) => a.file === r.file)), ...add] });
  };

  return (
    <>
      <button className="back" onClick={onDone}>
        <IcBack />
        Skill
      </button>
      <h3>{isNew ? (imported ? '匯入 Skill' : '新增 Skill') : initial.name}</h3>
      <p className="hint">{imported ? `從 ${initial.importedFrom} 讀入，確認後再匯入。` : '所有個人檔案共用。'}</p>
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
      <div className="group">
        <div className="gr">
          <span className="lbl">名稱</span>
          <input
            type="text"
            className="wide"
            maxLength={SKILL_LIMITS.name}
            placeholder="例如：整理週報"
            value={d.name}
            onChange={(e) => set({ name: e.target.value })}
          />
        </div>
        <div className="gr col">
          <span>什麼時候用</span>
          <textarea
            className="sk sm"
            placeholder="例如：使用者要寫週報、整理這週做了什麼時使用。做法寫在下面，不要寫在這裡"
            value={d.description}
            onChange={(e) => set({ description: e.target.value })}
          />
          <Count n={d.description.length} max={SKILL_LIMITS.description}>
            助理靠這段判斷要不要自己拿來用，寫清楚適合的情況。
          </Count>
        </div>
        <div className="gr col">
          <span>做法</span>
          <textarea
            className="sk"
            placeholder="一步一步寫下怎麼做"
            value={d.instructions}
            onChange={(e) => set({ instructions: e.target.value })}
          />
          <Count n={d.instructions.length} max={SKILL_LIMITS.instructions}>
            可以用 Markdown；太長的內容可以移到參考檔，助理需要時才讀。
          </Count>
        </div>
      </div>

      {/* 需要的 MCP 伺服器（07 §5.9 ⑤、UI-11）：存在 SKILL.md 標準的 compatibility */}
      <div className="group">
        <div className="gr col">
          <span>需要的 MCP 伺服器</span>
          <small>選填。個人檔案沒開啟選取的伺服器時，助理不會用這個 Skill。</small>
        </div>
        <McpNeedRows value={d.mcp ?? []} onChange={(mcp) => set({ mcp })} onGoMcp={onGoMcp} />
      </div>

      <div className="group">
        <div className="gr col">
          <span>使用時要填的欄位</span>
          <small>
            選填。只有從 / 選這個 Skill 時會先跳出表單請你填；助理自己挑的時候看不到欄位，要它先問什麼請寫在做法裡。
          </small>
        </div>
        {d.fields.map((f, i) => (
          <div key={i} className="gr skf">
            <input
              type="text"
              placeholder="欄位名稱，例如：哪一週"
              maxLength={SKILL_LIMITS.fieldLabel}
              value={f.label}
              onChange={(e) => setField(i, { label: e.target.value })}
            />
            <select value={f.type} onChange={(e) => setField(i, { type: e.target.value as SkillFieldType })}>
              {SKILL_FIELD_TYPES.map((t) => (
                <option key={t} value={t}>
                  {TYPE_TEXT[t]}
                </option>
              ))}
            </select>
            {f.type === 'select' && (
              <input
                type="text"
                placeholder="選項，用逗號分開"
                value={(f.options ?? []).join('，')}
                onChange={(e) => setField(i, { options: e.target.value.split(/[,，、]/).map((x) => x.trim()) })}
              />
            )}
            <label className="chk">
              <input
                type="checkbox"
                checked={f.required}
                onChange={(e) => setField(i, { required: e.target.checked })}
              />
              必填
            </label>
            <button className="act" onClick={() => set({ fields: d.fields.filter((_, j) => j !== i) })}>
              移除
            </button>
          </div>
        ))}
        {d.fields.length < SKILL_LIMITS.fields && (
          <div
            className="gr link"
            onClick={() => set({ fields: [...d.fields, { label: '', type: 'text', required: false }] })}
          >
            加入欄位…
          </div>
        )}
      </div>

      <div className="group">
        {d.references.length ? (
          d.references.map((r) => (
            <div key={r.file} className="gr cap">
              <IcDoc />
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
              <button className="act" onClick={() => set({ references: d.references.filter((x) => x !== r) })}>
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
      {createPortal(
        <div className={'alert-bg' + (askDel ? ' on' : '')} onKeyDown={(e) => e.key === 'Escape' && setAskDel(false)}>
          <div className="alert" role="alertdialog">
            <b>刪除「{initial.name}」？</b>
            <p>所有個人檔案都不能再用這個 Skill，無法復原。</p>
            <div className="row">
              <button autoFocus onClick={() => setAskDel(false)}>
                取消
              </button>
              <button
                className="del"
                onClick={() => {
                  setAskDel(false);
                  if (id) void api.skills.delete(id).then(onDone, (e: Error) => setErr(e.message));
                }}
              >
                刪除
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/**
 * 文字區下面那一行（跟角色設定一樣）：左邊說明、右邊「字數 / 上限」；快到上限變橘色，超過變紅色（匯入的可能超過，存的時候 Main 會擋）
 */
export function Count({ n, max, children }: { n: number; max: number; children: React.ReactNode }) {
  const state = n > max ? ' over' : max - n <= max * 0.05 ? ' near' : '';
  return (
    <div className={'cnt' + state}>
      <small>{children}</small>
      <span>
        {n.toLocaleString()} / {max.toLocaleString()}
        {n > max && `，超過 ${(n - max).toLocaleString()} 字`}
      </span>
    </div>
  );
}
