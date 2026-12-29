import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './ui-kit/tokens.css';
import './ui-kit/base.css';
import './ui-kit/flow.css';
import { startVisits } from './hosted/visits';
import { App } from './shell/App';

startVisits();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
