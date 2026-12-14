import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { setupPage } from './page';
import { PRODUCT } from '@projecta/shared';
// 主視窗的樣式（造型包的 CSS 由 ballSkin.ts 在執行時加在最後面，09 §22）
import './styles/apple.css';
import './styles/bot.css';
import './styles/main-window.css';
import { App } from './App';

document.title = PRODUCT.name;

setupPage();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
