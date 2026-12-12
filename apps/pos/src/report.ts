/** Sends a screen error to the Nuskha PC's log (nuskha.log) and on to HQ. Never throws. */
export function reportError(kind: string, e: unknown) {
  try {
    const err = e as { message?: string; stack?: string };
    void fetch('/api/client-error', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, message: String(err?.message ?? e).slice(0, 500), stack: String(err?.stack ?? '').slice(0, 1500), page: location.pathname }) }).catch(() => {});
  } catch { /* nothing */ }
}
