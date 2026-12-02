import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PRODUCT } from '@projecta/shared';
// 樣式比 App 先載入：彩蛋「小愛」的樣式（App → Bot → ballSkin → ball/xiaoai）要排在後面（09 §22）
import './styles/apple.css';
import './styles/main-window.css';
import { App } from './App';

document.title = PRODUCT.name;

// 外觀：第 2 階段先跟隨系統（淺色 / 深色的切換在第 4 階段的「一般」）
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => (document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light');
applyTheme();
dark.addEventListener('change', applyTheme);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
