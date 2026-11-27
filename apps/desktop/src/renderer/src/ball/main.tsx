// 懸浮球的頁面（09 §10）：跟主視窗同一套 preload（window.<介面名稱>），只多了 ball.*；小面板用主視窗的對話元件
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BallApp } from './BallApp';
import '../styles/apple.css';
// 小面板的訊息、工具步驟、確認卡、輸入膠囊跟主視窗同一套（09 §10 6b 決定 ④）
import '../styles/main-window.css';
import './anim.css';
import './ball.css';
import './panel.css';

// 選單跟著淺色 / 深色（球本身固定白色，10 §5.6）
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => (document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light');
applyTheme();
dark.addEventListener('change', applyTheme);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BallApp />
  </StrictMode>,
);
