import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { painting } from '../../../../packages/design/src/index.ts';
import { App } from './App.tsx';
import { followSystemButtons } from './follow-system-buttons.ts';
import '../../../../packages/design/tokens.css';
import '../../../../packages/design/fonts/fonts.css';
import '../../../../packages/design/components.css';
import './app.css';

// Before the first picture, so that the bar is not drawn under the system's buttons and then moved
followSystemButtons(() => window.gk.windowWidth());

createRoot(document.getElementById('app')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// How long the timeline's last painting took, for whoever measures (apps/desktop/test)
Object.defineProperty(window, 'gkPainting', { value: painting });
