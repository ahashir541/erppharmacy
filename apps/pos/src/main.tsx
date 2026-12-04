import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';
import { isViewRoute, OwnerView } from './screens/OwnerView.tsx';
import { serverMode } from './backend/server.ts';
import { softwareMode } from './desktop.ts';
import { applyDisplayPrefs } from './office/admin.tsx';
import { installZoomKeys } from './zoom.ts';
import './tokens.css';
import './styles.css';
import './office/office.css';
import './theme-dark-auto.css';
import './theme-dark.css';

applyDisplayPrefs();
installZoomKeys();
// Nuskha Local on the shop PCs is always software; Nuskha Cloud only in an app window.
softwareMode(serverMode);

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isViewRoute() ? <OwnerView /> : <App />}
  </React.StrictMode>,
);
