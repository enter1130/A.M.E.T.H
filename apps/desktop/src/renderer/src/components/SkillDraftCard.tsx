// 從對話存成 Skill 的確認卡（09 §17 步驟 6、10 §8、UI-06「存成 Skill」）：藍色標籤「新增 Skill」，名稱、什麼時候用、做法都可以改
// 按「儲存」走設定頁同一條 skills.save（同一套檢查，決定 ②），存好才回覆允許；存不了在卡片上說原因、不關
// 主視窗和懸浮球小面板共用（Steps 裡用）
import { useEffect, useState } from 'react';
import { api } from '../state';
import { setSkillNames } from './toolText';

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export function SkillDraftCard(props: { args: unknown; onDone: (decision: 'allow' | 'deny') => void }) {
  const a = (props.args ?? {}) as Record<string, unknown>;
  const [name, setName] = useState(str(a.name));
  const [description, setDescription] = useState(str(a.description));
  const [instructions, setInstructions] = useState(str(a.instructions));
  const [names, setNames] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api.skills.list().then(
      (l) => setNames(l.map((x) => x.name)),
      () => {},
    );
  }, []);

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await api.skills.save({ name, description, instructions, fields: [], references: [] });
      // 步驟和「使用了 Skill」顯示中文名稱要用新的清單
      void api.skills.list().then(
        (l) => setSkillNames(l.map((x) => ({ id: x.id, name: x.name }))),
        () => {},
      );
      props.onDone('allow');
    } catch (e) {
      setErr((e as Error).message);
      setBusy(false);
    }
  };

  return (
    <div className="card skdraft">
      <span className="k info">新增 Skill</span>
      <b>確認要存的內容，可以直接改</b>
      <label className="skfld">
        <span>名稱</span>
        <input value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="skfld">
        <span>什麼時候用</span>
        <textarea className="sm" value={description} onChange={(e) => setDescription(e.target.value)} />
      </label>
      <label className="skfld">
        <span>做法</span>
        <textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} />
      </label>
      {names.includes(name.trim()) && (
        <p className="warnt">已經有同名的 Skill「{name.trim()}」，儲存會另外新增一個。</p>
      )}
      <p>所有個人檔案共用，會在目前的個人檔案啟用。使用時要填的欄位和參考檔，存好後到 設定 → Skill 加。</p>
      {err && <small className="skerr">{err}</small>}
      <div className="acts">
        <button className="btn" disabled={busy} onClick={() => props.onDone('deny')}>
          取消
        </button>
        <button className="btn pri" disabled={busy} onClick={() => void save()}>
          儲存
        </button>
      </div>
    </div>
  );
}
