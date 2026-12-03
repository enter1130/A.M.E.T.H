// 對話裡用 Skill 和任務卡（第二版，10 §8、UI-06）：輸入欄打 / 出現清單（Skill 一組、任務一組）→ 選了之後輸入欄前面一個標籤；
// 有欄位的 Skill 跳出表單；需要的 MCP 伺服器這個個人檔案沒開啟的，選了跳提示、不送出（07 §5.9 ⑤、UI-11）。主視窗和懸浮球小面板共用（useChatBox 裡用）。打 / 指定的 Skill、任務卡跟著 chat.send 送出
// （09 §17 決定 ① A、§19 決定 ⑤：任務卡在目前的對話裡跑；定時的「讓助理做事」任務也能從這裡馬上執行一次，不影響排程）
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { fmtTrigger, type SkillSummary, type TaskInfo } from '@projecta/shared';
import { api } from '../state';
import { IcSkill, IcTasks } from './icons';
import { McpMissingTag } from './McpNeeds';
import { setSkillNames } from './toolText';

/** 填好的欄位 → 提問的內容（提問氣泡只放你填的和寫的，10 §8） */
function compose(skill: SkillSummary, values: Record<string, string>, extra: string): string {
  const lines = skill.fields
    .filter((f) => values[f.label]?.trim())
    .map((f) => `${f.label}：${values[f.label]!.trim()}`);
  const body = [...lines, extra.trim()].filter(Boolean).join('\n');
  return body || `使用「${skill.name}」`;
}

/** onGoMcp：缺伺服器的提示按「前往設定」（主視窗到 MCP 頁，小面板打開主視窗的設定頁） */
export function useSkillPicker(sendNow: (text: string, skillId: string) => void, onGoMcp: () => void) {
  const [skills, setSkills] = useState<SkillSummary[]>([]);
  const [menu, setMenu] = useState<{ q: string; i: number } | null>(null);
  const [chosen, setChosen] = useState<SkillSummary | null>(null);
  /** 選了的任務卡 */
  const [card, setCard] = useState<TaskInfo | null>(null);
  /** 可以在對話裡跑的任務：讓助理做事的（手動的、定時的都可以） */
  const [tasks, setTasks] = useState<TaskInfo[]>([]);
  const [form, setForm] = useState<{ skill: SkillSummary; values: Record<string, string>; err: string } | null>(null);
  const [folders, setFolders] = useState<string[]>([]);
  /** 選到缺 MCP 伺服器的 Skill：跳出的提示 */
  const [need, setNeed] = useState<SkillSummary | null>(null);

  // 這個個人檔案啟用的 Skill；步驟顯示中文名稱也用這份
  const load = () =>
    void api.skills.list().then(
      (l) => {
        setSkillNames(l.map((x) => ({ id: x.id, name: x.name })));
        setSkills(l.filter((x) => x.enabled));
      },
      () => {},
    );
  const loadTasks = () =>
    void api.tasks.list().then(
      (l) => setTasks(l.filter((t) => t.status === 'pending' && t.task.action.kind === 'run')),
      () => {},
    );
  useEffect(() => {
    load();
    loadTasks();
  }, []);

  const q = menu?.q.toLowerCase() ?? '';
  const skillItems = menu ? skills.filter((x) => !q || (x.name + x.description).toLowerCase().includes(q)) : [];
  const taskItems = menu ? tasks.filter((t) => !q || t.text.toLowerCase().includes(q)) : [];
  /** 上下鍵在兩組之間連著走：先 Skill 再任務 */
  const items: ({ kind: 'skill'; sk: SkillSummary } | { kind: 'task'; t: TaskInfo })[] = [
    ...skillItems.map((sk) => ({ kind: 'skill' as const, sk })),
    ...taskItems.map((t) => ({ kind: 'task' as const, t })),
  ];
  const choose = (it: (typeof items)[number]) => {
    if (it.kind === 'skill') return pick(it.sk);
    setMenu(null);
    setCard(it.t);
  };

  const pick = (sk: SkillSummary) => {
    setMenu(null);
    if (sk.missingMcp.length) return setNeed(sk);
    if (sk.fields.length) {
      if (sk.fields.some((f) => f.type === 'folder')) void api.folders.list().then(setFolders, () => {});
      setForm({ skill: sk, values: {}, err: '' });
    } else setChosen(sk);
  };

  /** 輸入欄改變：開頭是 / 就打開清單（還沒選 Skill 時） */
  const onText = (v: string) => {
    if (!chosen && !card && v.startsWith('/') && !v.includes('\n')) {
      if (!menu) {
        load();
        loadTasks();
      }
      setMenu({ q: v.slice(1).trim(), i: 0 });
    } else if (menu) setMenu(null);
  };

  /** 清單開著時的按鍵：上下選、Enter 選、Esc 關；有處理回傳 true（輸入欄就不送出） */
  const onKey = (e: React.KeyboardEvent, clearText: () => void): boolean => {
    if (!menu) {
      // 標籤在、輸入欄空的時候按 Backspace：拿掉標籤
      if (e.key === 'Backspace' && (chosen || card) && !(e.currentTarget as HTMLTextAreaElement).value) {
        setChosen(null);
        setCard(null);
        return true;
      }
      return false;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = items.length || 1;
      setMenu({ ...menu, i: (menu.i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n });
      return true;
    }
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      const it = items[menu.i];
      if (it) {
        clearText();
        choose(it);
      }
      return true;
    }
    if (e.key === 'Escape') {
      setMenu(null);
      return true;
    }
    return false;
  };

  /** 送出時：有選 Skill 就組好提問、帶上內部名稱；選了任務卡就帶任務 ID（提問是補充的話，可以空白）；然後拿掉標籤 */
  const take = (text: string): { text: string; skillId?: string; taskId?: string } => {
    if (card) {
      setCard(null);
      return { text, taskId: card.id };
    }
    if (!chosen) return { text };
    const r = { text: compose(chosen, {}, text), skillId: chosen.id };
    setChosen(null);
    return r;
  };

  const opt = (i: number, key: string, icon: React.ReactNode, name: string, sub: string, tag?: React.ReactNode) => (
    <div
      key={key}
      role="option"
      aria-selected={i === menu?.i}
      className={'sopt' + (i === menu?.i ? ' on' : '')}
      onMouseDown={(e) => {
        e.preventDefault();
        choose(items[i]!);
      }}
    >
      {icon}
      {/* 名稱一行、說明放第二行（2026-12-02 使用者要求） */}
      <span className="sotx">
        <b>{name}</b>
        <small>{sub}</small>
      </span>
      {tag}
    </div>
  );
  const menuEl = menu && (
    <div className="slashpop" role="listbox" aria-label="Skill 和任務">
      <div className="sgrp">Skill</div>
      {skillItems.length ? (
        skillItems.map((sk, i) =>
          opt(
            i,
            sk.id,
            <IcSkill />,
            sk.name,
            sk.description.split('\n')[0] ?? '',
            sk.missingMcp.length ? <McpMissingTag names={sk.missingMcp} /> : undefined,
          ),
        )
      ) : (
        <div className="sempty">
          {skills.length ? '沒有符合的 Skill' : '這個個人檔案還沒有啟用的 Skill（設定 → Skill）'}
        </div>
      )}
      {/* 任務卡（09 §19 決定 ⑤）：手動的、定時的「讓助理做事」任務；在目前的對話裡跑 */}
      {taskItems.length > 0 && (
        <>
          <div className="sgrp">任務</div>
          {taskItems.map((t, j) =>
            opt(
              skillItems.length + j,
              t.id,
              <IcTasks />,
              t.text,
              t.task.trigger.kind === 'manual'
                ? '手動 · 在這個對話裡執行'
                : `${fmtTrigger(t.task.trigger)} · 馬上執行一次`,
            ),
          )}
        </>
      )}
    </div>
  );

  const chipEl = card ? (
    <span className="skchip" title="在目前的對話裡執行這個任務">
      任務：{card.text}
      <button aria-label="不執行這個任務" onClick={() => setCard(null)}>
        ✕
      </button>
    </span>
  ) : (
    chosen && (
      <span className="skchip" title={chosen.description}>
        Skill：{chosen.name}
        <button aria-label="不用這個 Skill" onClick={() => setChosen(null)}>
          ✕
        </button>
      </span>
    )
  );

  const start = () => {
    if (!form) return;
    const miss = form.skill.fields.find((f) => f.required && !form.values[f.label]?.trim());
    if (miss) return setForm({ ...form, err: `請填「${miss.label}」` });
    sendNow(compose(form.skill, form.values, ''), form.skill.id);
    setForm(null);
  };
  const formEl =
    form &&
    createPortal(
      <div className="alert-bg on" onKeyDown={(e) => e.key === 'Escape' && setForm(null)}>
        <div className="alert skform" role="dialog" aria-label={`使用 Skill：${form.skill.name}`}>
          <b>使用 Skill：{form.skill.name}</b>
          <p>{form.skill.description}</p>
          {form.skill.fields.map((f, i) => {
            const v = form.values[f.label] ?? '';
            const set = (x: string) => setForm({ ...form, values: { ...form.values, [f.label]: x }, err: '' });
            return (
              <label key={f.label} className="skfld">
                <span>
                  {f.label}
                  {f.required ? '' : '（選填）'}
                </span>
                {f.type === 'multiline' ? (
                  <textarea autoFocus={i === 0} value={v} onChange={(e) => set(e.target.value)} />
                ) : f.type === 'select' ? (
                  <select value={v} onChange={(e) => set(e.target.value)}>
                    <option value="">請選擇</option>
                    {(f.options ?? []).map((o) => (
                      <option key={o}>{o}</option>
                    ))}
                  </select>
                ) : f.type === 'folder' ? (
                  <select value={v} onChange={(e) => set(e.target.value)}>
                    <option value="">{folders.length ? '選一個授權資料夾' : '還沒有授權資料夾'}</option>
                    {folders.map((o) => (
                      <option key={o}>{o}</option>
                    ))}
                  </select>
                ) : (
                  <input
                    autoFocus={i === 0}
                    type={f.type === 'date' ? 'date' : 'text'}
                    value={v}
                    onChange={(e) => set(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && start()}
                  />
                )}
              </label>
            );
          })}
          {form.err && <small className="skerr">{form.err}</small>}
          <div className="row">
            <button onClick={() => setForm(null)}>取消</button>
            <button className="ok" onClick={start}>
              開始
            </button>
          </div>
        </div>
      </div>,
      document.body,
    );

  const needEl =
    need &&
    createPortal(
      <div className="alert-bg on" onKeyDown={(e) => e.key === 'Escape' && setNeed(null)}>
        <div className="alert skneed" role="alertdialog" aria-label="這個 Skill 現在不能用">
          <b>這個 Skill 現在不能用</b>
          <p>「{need.name}」需要的 MCP 伺服器，這個個人檔案還沒開啟：</p>
          <ul>
            {need.missingMcp.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
          <div className="row">
            <button autoFocus onClick={() => setNeed(null)}>
              取消
            </button>
            <button
              className="ok"
              onClick={() => {
                setNeed(null);
                onGoMcp();
              }}
            >
              前往設定
            </button>
          </div>
        </div>
      </div>,
      document.body,
    );

  return { chosen: chosen ?? card, onText, onKey, take, menuEl, chipEl, formEl, needEl };
}
