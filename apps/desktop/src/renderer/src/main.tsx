import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PRODUCT } from '@projecta/shared';
// 主視窗的樣式（造型包的 CSS 由 ballSkin.ts 在執行時加在最後面，09 §22）
import './styles/apple.css';
import './styles/main-window.css';
import { App } from './App';

document.title = PRODUCT.name;

// 外觀：照系統的深淺色；使用者在「一般」選的外觀由 Main 設成 nativeTheme（10 §4.7），這裡跟著 prefers-color-scheme 就會換
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const applyTheme = () => (document.documentElement.dataset.theme = dark.matches ? 'dark' : 'light');
applyTheme();
dark.addEventListener('change', applyTheme);

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
