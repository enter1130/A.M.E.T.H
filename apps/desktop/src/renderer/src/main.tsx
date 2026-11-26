import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { PRODUCT } from '@projecta/shared';
import { App } from './App';
import './styles/apple.css';
import './styles/main-window.css';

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
