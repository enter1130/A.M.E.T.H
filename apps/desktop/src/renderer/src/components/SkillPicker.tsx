// 對話裡用 Skill 和任務卡（第二版，10 §8、UI-06）：輸入欄打 / 出現清單（Skill 一組、任務一組）→ 選了之後輸入欄前面一個標籤；
// 需要的 MCP 伺服器這個個人檔案沒啟用的，選了跳提示、不送出（07 §5.9 ⑤、UI-11）。主視窗和懸浮球小面板共用（useChatBox 裡用）。打 / 指定的 Skill、任務卡跟著 chat.send 送出
// （09 §17 決定 ① A、§19 決定 ⑤：任務卡在目前的對話裡跑；定時的「讓助理做事」任務也能從這裡馬上執行一次，不影響排程）
import { useState } from 'react';
import { fmtTrigger, mcpMissingWhy, taskSkillId, type SkillSummary, type TaskInfo } from '@projecta/shared';
import { type Draft, type SettingsCat } from '../state';
import { IcSkill, IcTasks } from './icons';
import { McpMissingTag } from './McpNeeds';
import { useSkills } from './useSkills';
import { useTasks } from './useTasks';
import { Alert } from './Alert';

/** 提問的內容：你寫的；沒寫就是「使用「名稱」」（Skill 要的資料由助理在對話裡問，2026-12-08 拿掉欄位表單，技術驗證 47） */
function compose(skill: SkillSummary, extra: string): string {
  return extra.trim() || `使用「${skill.name}」`;
}

/**
 * goSettings：缺伺服器的提示按「前往設定」到 MCP 頁、清單沒有 Skill 時點「設定 → Skill」到 Skill 頁（主視窗換頁，小面板打開主視窗的設定頁，全面檢查 43b）。
 * clearText：選了清單裡的一項就清空輸入欄（拿掉打的「/…」）；按 Enter 和用滑鼠點都一樣（2026-12-09 滑鼠點的會留下「/」）。
 * tag、setTag：選了的 Skill 或任務卡，放在這個對話的草稿裡（跟打的字一樣，換對話、進設定頁都還在，10 §6.4）
 */
export function useSkillPicker(
  goSettings: (cat: SettingsCat) => void,
  clearText: () => void,
  tag: Draft['tag'],
  setTag: (t: Draft['tag']) => void,
  /** 目前的個人檔案：換了就重讀任務（清單是這個個人檔案的；步驟上的任務名稱也跟著換） */
  profileId: string | undefined,
) {
  // 這個個人檔案啟用的 Skill
  const sk = useSkills();
  const skills = sk.list?.filter((x) => x.enabled) ?? [];
  const [menu, setMenu] = useState<{ q: string; i: number } | null>(null);
  const chosen = tag?.kind === 'skill' ? tag.skill : null;
  /** 選了的任務卡 */
  const card = tag?.kind === 'task' ? tag.task : null;
  /** 可以在對話裡跑的任務：讓助理做事的（手動的、定時的都可以） */
  const tk = useTasks([profileId]);
  const tasks = (tk.list ?? []).filter(({ task: t }) => t.status === 'pending' && t.action.kind === 'run' && !t.paused);
  /** 選到缺 MCP 伺服器的 Skill：跳出的提示 */
  const [need, setNeed] = useState<SkillSummary | null>(null);

  const q = menu?.q.toLowerCase() ?? '';
  const skillItems = menu ? skills.filter((x) => !q || (x.name + x.description).toLowerCase().includes(q)) : [];
  const taskItems = menu ? tasks.filter((t) => !q || t.task.name.toLowerCase().includes(q)) : [];
  /** 上下鍵在兩組之間連著走：先 Skill 再任務 */
  const items: ({ kind: 'skill'; sk: SkillSummary } | { kind: 'task'; t: TaskInfo })[] = [
    ...skillItems.map((sk) => ({ kind: 'skill' as const, sk })),
    ...taskItems.map((t) => ({ kind: 'task' as const, t })),
  ];
  /** 任務指定的 Skill（缺 MCP 時任務項目也標出來、選了跳同一個提示，全面檢查 08A-13） */
  const skillOf = (t: TaskInfo) => {
    const id = taskSkillId(t.task);
    return id ? sk.list?.find((x) => x.id === id) : undefined;
  };
  const choose = (it: (typeof items)[number]) => {
    clearText();
    if (it.kind === 'skill') return pick(it.sk);
    setMenu(null);
    const s = skillOf(it.t);
    if (s?.missingMcp.length) return setNeed(s);
    setTag({ kind: 'task', task: it.t });
  };

  const pick = (sk: SkillSummary) => {
    setMenu(null);
    if (sk.missingMcp.length) return setNeed(sk);
    setTag({ kind: 'skill', skill: sk });
  };

  /** 輸入欄改變：開頭是 / 就打開清單（還沒選 Skill 時） */
  const onText = (v: string) => {
    if (!chosen && !card && v.startsWith('/') && !v.includes('\n')) {
      if (!menu) {
        sk.load();
        tk.load();
      }
      setMenu({ q: v.slice(1).trim(), i: 0 });
    } else if (menu) setMenu(null);
  };

  /** 清單開著時的按鍵：上下選、Enter 選、Esc 關；有處理回傳 true（輸入欄就不送出） */
  const onKey = (e: React.KeyboardEvent): boolean => {
    if (!menu) {
      // 標籤在、輸入欄空的時候按 Backspace：拿掉標籤
      if (e.key === 'Backspace' && tag && !(e.currentTarget as HTMLTextAreaElement).value) {
        setTag(undefined);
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
      if (it) choose(it);
      return true;
    }
    if (e.key === 'Escape') {
      setMenu(null);
      return true;
    }
    return false;
  };

  /** 送出的內容：有選 Skill 就組好提問、帶上內部名稱；選了任務卡就帶任務 ID（提問是補充的話，可以空白）。標籤跟著草稿一起清掉 */
  const request = (d: Pick<Draft, 'text' | 'tag'>): { text: string; skillId?: string; taskId?: string } =>
    d.tag?.kind === 'task'
      ? { text: d.text, taskId: d.tag.task.task.id }
      : d.tag?.kind === 'skill'
        ? { text: compose(d.tag.skill, d.text), skillId: d.tag.skill.id }
        : { text: d.text };

  const opt = (i: number, key: string, icon: React.ReactNode, name: string, sub: string, mark?: React.ReactNode) => (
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
      {/* 名稱一行、說明放第二行（2026-12-02 使用者要求）；「缺少 MCP」接在名稱後面，跟設定頁的 Skill 清單一樣（2026-12-09 使用者要求） */}
      <span className="sotx">
        <span className="sonm">
          <b>{name}</b>
          {mark}
        </span>
        <small>{sub}</small>
      </span>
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
            sk.missingMcp.length ? <McpMissingTag list={sk.missingMcp} /> : undefined,
          ),
        )
      ) : (
        <div className="sempty">
          {skills.length ? (
            '沒有符合的 Skill'
          ) : (
            <>
              這個個人檔案還沒有啟用的 Skill（
              <button
                className="lnk2"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setMenu(null);
                  goSettings('skills');
                }}
              >
                設定 → Skill
              </button>
              ）
            </>
          )}
        </div>
      )}
      {/* 任務卡（09 §19 決定 ⑤）：手動的、定時的「讓助理做事」任務；在目前的對話裡跑 */}
      {taskItems.length > 0 && (
        <>
          <div className="sgrp">任務</div>
          {taskItems.map((t, j) => {
            const miss = skillOf(t)?.missingMcp ?? [];
            return opt(
              skillItems.length + j,
              t.task.id,
              <IcTasks />,
              t.task.name,
              t.task.trigger.kind === 'manual'
                ? '手動 · 在這個對話裡執行'
                : `${fmtTrigger(t.task.trigger)} · 馬上執行一次`,
              miss.length ? <McpMissingTag list={miss} /> : undefined,
            );
          })}
        </>
      )}
    </div>
  );

  const chipEl = card ? (
    <span className="skchip" title="在目前的對話裡執行這個任務">
      任務：{card.task.name}
      <button aria-label="不執行這個任務" onClick={() => setTag(undefined)}>
        ✕
      </button>
    </span>
  ) : (
    chosen && (
      <span className="skchip" title={chosen.description}>
        Skill：{chosen.name}
        <button aria-label="不用這個 Skill" onClick={() => setTag(undefined)}>
          ✕
        </button>
      </span>
    )
  );

  const needEl = (
    <Alert open={!!need} onClose={() => setNeed(null)} className="skneed" label="這個 Skill 現在不能用">
      <b>這個 Skill 現在不能用</b>
      <p>「{need?.name}」需要的 MCP 伺服器現在用不了：</p>
      <ul>
        {need?.missingMcp.map((m) => (
          <li key={m.name}>
            {m.name}：{mcpMissingWhy(m)}
          </li>
        ))}
      </ul>
      <div className="row">
        <button onClick={() => setNeed(null)}>取消</button>
        <button
          className="ok"
          onClick={() => {
            setNeed(null);
            goSettings('mcp');
          }}
        >
          前往設定
        </button>
      </div>
    </Alert>
  );

  return { chosen: chosen ?? card, onText, onKey, request, menuEl, chipEl, needEl };
}
