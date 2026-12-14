// 懸浮球的頁面（09 §10、§18）：跟主視窗同一套 preload（window.<介面名稱>），只多了 ball.*；小面板是另一個頁面（panel.html）
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { setupPage } from '../page';
// 白球的樣式（造型包的 CSS 由 ballSkin.ts 在執行時加在最後面，跟白球一樣強的規則造型的蓋得過，09 §22）
import '../styles/apple.css';
import '../styles/bot.css';
import './anim.css';
import './ball.css';
import { BallApp } from './BallApp';

setupPage();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BallApp />
  </StrictMode>,
);
