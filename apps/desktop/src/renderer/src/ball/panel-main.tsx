// 懸浮球的小面板頁面（09 §18：自己一個視窗）：跟主視窗同一套 preload（window.<介面名稱>），只多了 panel.*；用主視窗的對話元件
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PanelApp } from './PanelApp';
import '../styles/apple.css';
// 小面板的訊息、工具步驟、確認卡、輸入膠囊跟主視窗同一套（09 §10 6b 決定 ④）
import '../styles/main-window.css';
import './panel.css';
import './panel-window.css';

const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => (document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light');
applyTheme();
dark.addEventListener('change', applyTheme);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <PanelApp />
  </StrictMode>,
);
