import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { Gallery } from '../src/index.ts';
import { Live } from './live.tsx';
import '../tokens.css';
import '../fonts/fonts.css';
import '../components.css';
import './gallery.css';

createRoot(document.getElementById('page')!).render(
  <StrictMode>
    <Gallery />
    <Live />
  </StrictMode>,
);
