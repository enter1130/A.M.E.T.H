// 主視窗（10 §6）：第一次啟動是設定精靈；之後是側欄＋對話區，或設定頁
import { useEffect, useState } from 'react';
import { Chat } from './components/Chat';
import { Onboarding } from './components/Onboarding';
import { Settings } from './components/Settings';
import { Sidebar } from './components/Sidebar';
import { useAccent } from './components/Profiles';
import { LeaveAsk } from './components/leave';
import { useAppState } from './state';

/** 視窗窄於 720px：側欄自動收起（10 §6.1） */
const NARROW = 720;

export function App() {
  const s = useAppState();
  // 強調色跟著目前的個人檔案（UI-03）
  useAccent(s.profile?.color);
  const [narrow, setNarrow] = useState(() => window.innerWidth < NARROW);
  const [sideOpen, setSideOpen] = useState(true);
  const [wizardDone, setWizardDone] = useState(false);

  useEffect(() => {
    const onResize = () => setNarrow(window.innerWidth < NARROW);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => setSideOpen(!narrow), [narrow]);

  if (!s.settings) return null;
  if (!s.settings.onboarded && !wizardDone) return <Onboarding s={s} onDone={() => setWizardDone(true)} />;

  return (
    <div className={'win' + (sideOpen ? '' : ' collapsed')}>
      {s.view.page === 'settings' ? (
        <Settings s={s} v={s.view} />
      ) : (
        <div className="body">
          <Sidebar s={s} />
          <Chat s={s} sideOpen={sideOpen} onToggleSide={() => setSideOpen(!sideOpen)} />
        </div>
      )}
      <LeaveAsk />
    </div>
  );
}
