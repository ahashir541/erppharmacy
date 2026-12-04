// The back office loads on its own, after the counter: a slow PC opens the counter faster.
import { lazy, Suspense, type ComponentProps } from 'react';
import { SplashHold } from '../splash.ts';

const loadOffice = () => import('./Office.tsx');
const OfficeLazy = lazy(() => loadOffice().then((m) => ({ default: m.Office })));

export function Office(p: ComponentProps<typeof OfficeLazy>) {
  return <Suspense fallback={<SplashHold />}><OfficeLazy {...p} /></Suspense>;
}

// Fetch it quietly once the counter is up, so opening the back office is instant.
if (typeof window !== 'undefined') window.setTimeout(() => { void loadOffice().catch(() => {}); }, 4000);
