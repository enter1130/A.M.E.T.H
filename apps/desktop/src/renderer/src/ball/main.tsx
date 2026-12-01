// 懸浮球的頁面（09 §10、§18）：跟主視窗同一套 preload（window.<介面名稱>），只多了 ball.*；小面板是另一個頁面（panel.html）
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BallApp } from './BallApp';
import '../styles/apple.css';
import './anim.css';
import './ball.css';
// 打字中（紙飛機繞圈）、射出、展開 / 收起時壓一下
import './panel.css';

// 淺色 / 深色（球本身固定白色，10 §5.6）
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => (document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light');
applyTheme();
dark.addEventListener('change', applyTheme);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BallApp />
  </StrictMode>,
);
