// 電腦使用習慣（09 §16、UI-08 第二版）：長期記憶頁的開關「從電腦使用習慣學習」，和下一層「電腦使用習慣」
// 在哪個個人檔案打開就記到哪裡，一次只能一個；打開前先確認；暫停只在這裡（系統匣不加）
import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ACTIVITY_TIMES, BUILTIN_BLOCK_RULES, type ActivityInfo, type ActivityItem } from '@projecta/shared';
import { api, type AppState } from '../state';
import { IcBack, IcChev, IcPlus } from './icons';

/** 讀狀態，改變時重讀（Main 通知） */
function useActivity(): [ActivityInfo | null, (i: ActivityInfo) => void] {
  const [info, setInfo] = useState<ActivityInfo | null>(null);
  useEffect(() => {
    const load = () => void api.activity.get().then(setInfo, () => {});
    load();
    return api.activity.onChanged(load);
  }, []);
  return [info, setInfo];
}

const hm = (t: number) =>
  new Date(t).toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit', hour12: false });
/** 「今天 18:00」「昨天 18:00」「11/28 18:00」 */
function when(t: number): string {
  const d = new Date(t);
  const today = new Date();
  const y = new Date();
  y.setDate(today.getDate() - 1);
  const same = (a: Date, b: Date) => a.toDateString() === b.toDateString();
  const day = same(d, today) ? '今天' : same(d, y) ? '昨天' : `${d.getMonth() + 1}/${d.getDate()}`;
  return `${day} ${hm(t)}`;
}
function lastLine(i: ActivityInfo): string {
  if (i.lastError) return `上次整理失敗：${i.lastError.message}`;
  if (i.lastOk) return `上次整理：${when(i.lastOk)}`;
  return `還沒整理過，每天 ${i.settings?.time ?? '18:00'} 整理`;
}
function StatusLabel({ i }: { i: ActivityInfo }) {
  return (
    <>
      <span className={'adot' + (i.pausedUntil ? ' p' : '')} />
      {i.pausedUntil ? `已暫停，${hm(i.pausedUntil)} 恢復` : '收集中'}
    </>
  );
}

/** 長期記憶頁的開關（放在記憶內容和「清除記憶…」中間） */
export function ActivityGroup({ s, onOpen }: { s: AppState; onOpen: () => void }) {
  const [info, setInfo] = useActivity();
  const [ask, setAsk] = useState(false);
  if (!info?.available) return null;
  const set = info.settings;
  const here = !!set?.enabled && set.profileId === s.profile?.id;
  const other = !!set?.enabled && !here;
  const name = s.profile?.name ?? '';
  const turn = (enabled: boolean) => void api.activity.set({ enabled }).then(setInfo, () => {});
  return (
    <>
      <div className="group">
        <div className="gr">
          <span className="lbl">
            從電腦使用習慣學習
            <small>
              {other
                ? `目前記到「${info.profileName ?? ''}」；打開會改成記到這裡`
                : here
                  ? `每天 ${set?.time} 整理一次；「最近在做什麼」只留最近 3 天，其他內容不會被蓋掉`
                  : '預設關閉。從你用的程式和視窗標題，每天整理一次寫進這份記憶'}
            </small>
          </span>
          <button
            className={'switch' + (here ? ' on' : '')}
            aria-label="從電腦使用習慣學習"
            aria-pressed={here}
            onClick={() => (here ? turn(false) : setAsk(true))}
          />
        </div>
        {here && (
          <div className="gr row" onClick={onOpen}>
            <span className="lbl">
              <StatusLabel i={info} />
              <small>電腦使用習慣 · {lastLine(info)}</small>
            </span>
            <IcChev />
          </div>
        )}
      </div>
      {/* 確認視窗放到 body 底下：留在這裡會卡在兩個群組中間，群組的間距（.group + .group）就沒了（2026-11-30 黏在一起） */}
      {createPortal(
        <div className={'alert-bg' + (ask ? ' on' : '')} onKeyDown={(e) => e.key === 'Escape' && setAsk(false)}>
          <div className="alert" role="alertdialog">
            <b>{other ? `改成記到「${name}」？` : '開始從電腦使用習慣學習？'}</b>
            <p>
              {other
                ? `之後的整理會寫進「${name}」的長期記憶；「${info.profileName ?? ''}」已經記住的內容不會刪掉。`
                : `App 會記下最前面的程式和視窗標題，每天整理一次寫進「${name}」的長期記憶。整理時會把當天的紀錄送給它使用的模型，整理完就刪掉。`}
            </p>
            <div className="row">
              <button autoFocus onClick={() => setAsk(false)}>
                取消
              </button>
              <button
                className="ok"
                onClick={() => {
                  setAsk(false);
                  turn(true);
                }}
              >
                {other ? '改成記到這裡' : '開啟'}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/** 下一層「電腦使用習慣」：狀態和暫停、每天整理的時間、今天收集到的內容、不記錄 */
export function ActivityPage({ s, onBack }: { s: AppState; onBack: () => void }) {
  const [info, setInfo] = useActivity();
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [adding, setAdding] = useState(false);
  const [kw, setKw] = useState('');
  useEffect(() => {
    if (open) void api.activity.today().then(setItems, () => {});
  }, [open, info]);
  if (!info?.settings) return null;
  const set = info.settings;
  const keywords = set.keywords;
  const saveKeywords = (k: string[]) => void api.activity.set({ keywords: k }).then(setInfo, () => {});
  const addKw = () => {
    const v = kw.trim();
    if (v && !keywords.includes(v)) saveKeywords([...keywords, v]);
    setKw('');
  };
  const min = (sec: number) => (sec < 60 ? '不到 1 分' : `${Math.round(sec / 60)} 分`);
  return (
    <>
      <button className="back" onClick={onBack}>
        <IcBack />
        長期記憶
      </button>
      <h3>電腦使用習慣</h3>
      <p className="hint">
        每天整理一次，寫進「{info.profileName ?? s.profile?.name}
        」的長期記憶。整台電腦只有一份，一次只記到一個個人檔案。
      </p>
      <div className="group">
        <div className="gr">
          <span className="lbl">
            <StatusLabel i={info} />
            <small>{lastLine(info)}</small>
          </span>
          <button className="btn sm" onClick={() => void api.activity.pause(!info.pausedUntil).then(setInfo, () => {})}>
            {info.pausedUntil ? '恢復收集' : '暫停 1 小時'}
          </button>
        </div>
        <div className="gr">
          <span className="lbl">
            每天整理<small>那時電腦沒開，就在下次開機後整理</small>
          </span>
          <select
            value={set.time}
            onChange={(e) => void api.activity.set({ time: e.target.value }).then(setInfo, () => {})}
          >
            {ACTIVITY_TIMES.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </div>
      </div>
      <div className="group">
        <div className="gr row" onClick={() => setOpen(!open)}>
          <span className="lbl">
            今天收集到的內容
            <small>整理時送給「{info.profileName ?? s.profile?.name}」的模型，整理完就刪掉</small>
          </span>
          <span className={'achev' + (open ? ' on' : '')}>
            <IcChev />
          </span>
        </div>
        {open &&
          (items.length ? (
            items.map((t) => (
              <div key={t.app + '\t' + t.title} className="gr arow">
                <span className="lbl">
                  {t.title || '（沒有標題）'}
                  <small>{t.app}</small>
                </span>
                <span className="amin">{min(t.sec)}</span>
                <button
                  className="act"
                  onClick={() =>
                    void api.activity.remove(t.app, t.title).then(
                      () => setItems((x) => x.filter((y) => y !== t)),
                      () => {},
                    )
                  }
                >
                  移除
                </button>
              </div>
            ))
          ) : (
            <div className="gr">
              <span className="lbl val">今天還沒有收集到內容</span>
            </div>
          ))}
      </div>
      <div className="group">
        <div className="gr">
          <span className="lbl">
            不記錄<small>程式名稱或標題含有這些字就不記；灰色是內建的</small>
          </span>
        </div>
        <div className="kws">
          {BUILTIN_BLOCK_RULES.map((k) => (
            <span key={k} className="kw fix">
              {k}
            </span>
          ))}
          {keywords.map((k) => (
            <span key={k} className="kw">
              {k}
              <button aria-label={`移除 ${k}`} onClick={() => saveKeywords(keywords.filter((x) => x !== k))}>
                ×
              </button>
            </span>
          ))}
          {adding ? (
            <span className="kw add on">
              <input
                autoFocus
                value={kw}
                placeholder="例如：LINE"
                aria-label="新增不記錄的字"
                onChange={(e) => setKw(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') addKw();
                  if (e.key === 'Escape') {
                    setKw('');
                    setAdding(false);
                  }
                }}
                onBlur={() => {
                  setKw('');
                  setAdding(false);
                }}
              />
            </span>
          ) : (
            <button className="kw add" aria-label="新增不記錄的字" onClick={() => setAdding(true)}>
              <IcPlus />
            </button>
          )}
        </div>
      </div>
    </>
  );
}
