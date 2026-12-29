import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { painting } from '../../../../packages/design/src/index.ts';
import { App } from './App.tsx';
import '../../../../packages/design/tokens.css';
import '../../../../packages/design/fonts/fonts.css';
import '../../../../packages/design/components.css';
import './app.css';

createRoot(document.getElementById('app')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// How long the timeline's last painting took, for whoever measures (apps/desktop/test)
Object.defineProperty(window, 'gkPainting', { value: painting });
