// 任務表單的時間、日期、每月幾號欄（UI-17，2026-12-09）：Chromium 內建的時間 / 日期選單樣式改不了、還照系統語言顯示上午 / 下午，
// 換成 App 自己畫的面板（底色、圓角、陰影跟選單和下拉選單一樣）。
// 面板用原生的 popover（點外面、按 Esc 自動關，放在最上層不會被捲動區切掉）＋ CSS anchor 定位在欄位下面（空間不夠時往上）
import { useEffect, useId, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { IcBack, IcCalendar, IcChev, IcTasks } from './icons';

const pad = (n: number) => String(n).padStart(2, '0');
const WEEK = '日一二三四五六';

/** 欄位＋彈出面板；面板打開時才畫內容（每次打開照欄位現在的值） */
function PickField(p: {
  label: string;
  text: string;
  empty: boolean;
  icon: ReactNode;
  panel: (close: () => void) => ReactNode;
}) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const pop = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const anchor = `--pk-${id}`;
  const close = () => pop.current?.hidePopover();
  return (
    <>
      <button
        type="button"
        className={'pkfld' + (open ? ' open' : '')}
        style={{ anchorName: anchor } as CSSProperties}
        popoverTarget={`pk-${id}`}
        aria-label={p.label}
        aria-expanded={open}
      >
        <span className={p.empty ? 'ph' : undefined}>{p.text}</span>
        {p.icon}
      </button>
      <div
        ref={pop}
        id={`pk-${id}`}
        popover="auto"
        className="pkpop"
        style={{ positionAnchor: anchor } as CSSProperties}
        onToggle={(e) => setOpen((e as unknown as ToggleEvent).newState === 'open')}
      >
        {open && p.panel(close)}
      </div>
    </>
  );
}

/** 一欄可以點的清單；打開時捲到選中的那一格 */
function Column(p: { head: string; items: string[]; value: string; onPick: (v: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current?.querySelector<HTMLElement>('.on');
    if (el && box.current) box.current.scrollTop = el.offsetTop - box.current.clientHeight / 2 + el.clientHeight / 2;
  }, []);
  return (
    <div className="tpcol">
      <div className="tphd">{p.head}</div>
      <div className="tpls" ref={box} role="listbox" aria-label={p.head}>
        {p.items.map((x) => (
          <button
            key={x}
            type="button"
            role="option"
            aria-selected={x === p.value}
            className={x === p.value ? 'on' : undefined}
            onClick={() => p.onPick(x)}
          >
            {x}
          </button>
        ))}
      </div>
    </div>
  );
}

/** 時間面板：時、分兩欄（24 小時制，分每 5 分鐘一格；原本的分鐘不是 5 的倍數時多列那一格）；兩個都選了才填進欄位 */
function TimePanel(p: { value: string; onChange: (v: string) => void }) {
  const m0 = /^(\d{1,2}):(\d{2})$/.exec(p.value);
  const [h, setH] = useState(m0 ? pad(Number(m0[1])) : '');
  const [m, setM] = useState(m0 ? m0[2]! : '');
  const pick = (nh: string, nm: string) => {
    setH(nh);
    setM(nm);
    if (nh && nm) p.onChange(`${nh}:${nm}`);
  };
  const mins = Array.from({ length: 12 }, (_, i) => pad(i * 5));
  if (m && !mins.includes(m)) {
    mins.push(m);
    mins.sort();
  }
  return (
    <div className="tp">
      <Column head="時" items={Array.from({ length: 24 }, (_, i) => pad(i))} value={h} onPick={(x) => pick(x, m)} />
      <div className="tpsep" />
      <Column head="分" items={mins} value={m} onPick={(x) => pick(h, x)} />
    </div>
  );
}

/** 時間欄（HH:mm；沒填是空字串） */
export function TimeField(p: { value: string; onChange: (v: string) => void; label?: string }) {
  return (
    <PickField
      label={p.label ?? '時間'}
      text={p.value || '-- : --'}
      empty={!p.value}
      icon={<IcTasks />}
      panel={() => <TimePanel value={p.value} onChange={p.onChange} />}
    />
  );
}

const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const parseYmd = (s: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};

/** 月曆面板：過去的日期不能選、今天藍字；選了就關 */
function CalPanel(p: { value: string; onPick: (v: string) => void }) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const sel = parseYmd(p.value);
  const [month, setMonth] = useState(() => {
    const b = sel ?? today;
    return new Date(b.getFullYear(), b.getMonth(), 1);
  });
  const y = month.getFullYear();
  const mo = month.getMonth();
  const start = new Date(y, mo, 1 - month.getDay());
  const days = Array.from(
    { length: 42 },
    (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i),
  );
  return (
    <div className="cal">
      <div className="calh">
        <span>
          {y} 年 {mo + 1} 月
        </span>
        <button type="button" aria-label="上個月" onClick={() => setMonth(new Date(y, mo - 1, 1))}>
          <IcBack />
        </button>
        <button type="button" aria-label="下個月" onClick={() => setMonth(new Date(y, mo + 1, 1))}>
          <IcChev />
        </button>
      </div>
      <div className="calg" role="grid">
        {[...WEEK].map((w) => (
          <span key={w} className="calw">
            {w}
          </span>
        ))}
        {days.map((d) => {
          const past = d < today;
          const cls = [
            d.getMonth() !== mo ? 'out' : '',
            past ? 'past' : '',
            +d === +today ? 'today' : '',
            sel && +d === +sel ? 'on' : '',
          ]
            .filter(Boolean)
            .join(' ');
          return (
            <button
              key={+d}
              type="button"
              className={cls || undefined}
              disabled={past}
              aria-label={`${d.getMonth() + 1} 月 ${d.getDate()} 日`}
              onClick={() => p.onPick(ymd(d))}
            >
              {d.getDate()}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** 日期欄（YYYY-MM-DD；沒填是空字串） */
export function DateField(p: { value: string; onChange: (v: string) => void; label?: string }) {
  const d = parseYmd(p.value);
  return (
    <PickField
      label={p.label ?? '日期'}
      text={d ? `${d.getFullYear()}/${pad(d.getMonth() + 1)}/${pad(d.getDate())}（${WEEK[d.getDay()]}）` : '----/--/--'}
      empty={!d}
      icon={<IcCalendar />}
      panel={(close) => (
        <CalPanel
          value={p.value}
          onPick={(v) => {
            p.onChange(v);
            close();
          }}
        />
      )}
    />
  );
}

/** 每月幾號（1～31）：跟月曆同一種格子，一列 7 格；選了就關 */
export function DayField(p: { value: number; onChange: (v: number) => void; label?: string }) {
  return (
    <PickField
      label={p.label ?? '每月幾號'}
      text={`${p.value} 號`}
      empty={false}
      icon={<IcCalendar />}
      panel={(close) => (
        <div className="cal">
          <div className="calg" role="grid">
            {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
              <button
                key={d}
                type="button"
                className={d === p.value ? 'on' : undefined}
                aria-label={`${d} 號`}
                onClick={() => {
                  p.onChange(d);
                  close();
                }}
              >
                {d}
              </button>
            ))}
          </div>
        </div>
      )}
    />
  );
}
