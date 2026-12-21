// 「提供者」欄位（設定頁新增提供者、設定精靈共用，UI-43）：一個欄位，點開是短的清單（已經設定的、常用），
// 直接打字就從全部的提供者（Mastra 內建 300 多個）裡找。系統的下拉選單不能打字找，所以自己畫：
// 輸入框＋原生 popover（manual：輸入框本身在 popover 外面，用 auto 的話點輸入框就會被關掉），位置用 CSS anchor 對著欄位
import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { COMMON_PROVIDERS, type CatalogProvider } from '@projecta/shared';
import { kindName } from '../providers';

export interface PickItem {
  value: string;
  label: string;
}
export interface PickGroup {
  label: string;
  items: PickItem[];
}

/** 新增提供者的兩組：常用的（短清單）和全部的（打字找）；value 是 prefix＋種類 */
export function kindGroups(catalog: CatalogProvider[], prefix = '') {
  const item = (id: string) => ({ value: prefix + id, label: kindName(id, catalog) });
  return {
    common: COMMON_PROVIDERS.map(item),
    all: catalog.map((c) => item(c.id)),
  };
}

/** groups：點開時的短清單；all：打字時找的範圍（要包含 groups 裡的） */
export function ProviderField(p: {
  value: string;
  groups: PickGroup[];
  all: PickItem[];
  onChange: (value: string) => void;
  label?: string;
}) {
  const id = 'pv' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const pop = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  /** 打的字；null＝沒在打字，欄位顯示選好的名稱 */
  const [q, setQ] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);

  const shown = p.all.find((x) => x.value === p.value)?.label ?? '';
  const query = q?.trim().toLowerCase() ?? '';
  const groups: PickGroup[] = query
    ? [{ label: '', items: p.all.filter((x) => x.label.toLowerCase().includes(query)) }]
    : p.groups;
  const flat = groups.flatMap((g) => g.items);

  const show = () => {
    if (!open) pop.current?.showPopover();
  };
  const hide = () => {
    pop.current?.hidePopover();
    setQ(null);
  };
  const pick = (v: string) => {
    hide();
    input.current?.blur();
    if (v !== p.value) p.onChange(v);
  };
  const onKey = (e: KeyboardEvent) => {
    // 輸入法選字中的方向鍵、Enter、Esc 是輸入法的（全面檢查 08G-32）
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) return show();
      const n = flat.length;
      if (n) setHi((h) => (h + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
    } else if (e.key === 'Enter' && open && flat[hi]) {
      e.preventDefault();
      pick(flat[hi].value);
    } else if (e.key === 'Escape' && open) {
      // 只關清單，不做那個畫面自己的 Esc
      e.preventDefault();
      e.stopPropagation();
      hide();
    }
  };
  // 用方向鍵換到看不到的那一個：捲到看得到
  useEffect(() => {
    pop.current?.querySelector('.pvop.hi')?.scrollIntoView({ block: 'nearest' });
  }, [hi, open]);
  const anchor = { anchorName: `--${id}` } as CSSProperties;

  return (
    <span className={'pvfld' + (open ? ' open' : '')} style={anchor}>
      <input
        ref={input}
        type="text"
        className="pvin"
        role="combobox"
        aria-label={p.label ?? '提供者'}
        aria-expanded={open}
        aria-controls={id}
        value={q ?? shown}
        onFocus={(e) => {
          e.currentTarget.select();
          show();
        }}
        onClick={show}
        onBlur={hide}
        onChange={(e) => {
          setQ(e.target.value);
          setHi(0);
          show();
        }}
        onKeyDown={onKey}
      />
      <div
        ref={pop}
        id={id}
        popover="manual"
        role="listbox"
        className="pvpop"
        style={{ positionAnchor: `--${id}` } as CSSProperties}
        onToggle={(e) => {
          const o = (e as unknown as ToggleEvent).newState === 'open';
          setOpen(o);
          if (o)
            setHi(
              Math.max(
                0,
                flat.findIndex((x) => x.value === p.value),
              ),
            );
        }}
        // 按在清單上不讓輸入框失去焦點（不然還沒點到就關了）
        onMouseDown={(e) => e.preventDefault()}
      >
        {open &&
          (flat.length ? (
            groups.map((g) => (
              <div key={g.label} role="group" aria-label={g.label || undefined}>
                {g.label && <div className="pvog">{g.label}</div>}
                {g.items.map((x) => {
                  const i = flat.indexOf(x);
                  return (
                    <div
                      key={x.value}
                      role="option"
                      aria-selected={x.value === p.value}
                      className={'pvop' + (i === hi ? ' hi' : '')}
                      onMouseEnter={() => setHi(i)}
                      onClick={() => pick(x.value)}
                    >
                      {x.label}
                    </div>
                  );
                })}
              </div>
            ))
          ) : (
            <div className="pvnone">找不到「{q?.trim()}」</div>
          ))}
      </div>
    </span>
  );
}
