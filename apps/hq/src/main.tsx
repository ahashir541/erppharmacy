import React from 'react';
import { createRoot } from 'react-dom/client';
import '../../pos/src/tokens.css';
import '../../pos/src/styles.css';
import '../../pos/src/office/office.css';
import './hq.css';
import { App } from './App.tsx';
import { installZoomKeys } from '../../pos/src/zoom.ts';
import { softwareMode } from '../../pos/src/desktop.ts';

softwareMode(true);

installZoomKeys();
createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
