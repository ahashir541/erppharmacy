// Office | Counter: the owner's two modes, as one switch at the top of both screens, so the way in is
// also the way back. Salesmen never see it: they sign in straight to the counter.
export function ModeSwitch(props: { mode: 'office' | 'counter'; onOffice: () => void; onCounter: () => void }) {
  return (
    <div className="mode-switch" role="group" aria-label="Mode">
      <button type="button" className={props.mode === 'office' ? 'on' : ''} aria-pressed={props.mode === 'office'}
              onClick={props.mode === 'office' ? undefined : props.onOffice} title="Dashboard, stock, reports">Office</button>
      <button type="button" className={props.mode === 'counter' ? 'on' : ''} aria-pressed={props.mode === 'counter'}
              onClick={props.mode === 'counter' ? undefined : props.onCounter} title="Make sales (F2)">Counter <kbd>F2</kbd></button>
    </div>
  );
}
