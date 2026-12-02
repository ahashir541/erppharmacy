#!/bin/bash
# Nuskha (Mac): makes sure Nuskha is running, then opens it in its own window.
set -u
LABEL="pk.nuskha.server"
AGENT="$HOME/Library/LaunchAgents/$LABEL.plist"
URL="http://localhost:5199/"
NUSKHA="$HOME/Library/Application Support/Nuskha"
UID_NUM="$(id -u)"

up() { /usr/bin/curl -sf -m 2 "${URL}api/status" >/dev/null 2>&1; }

if ! up; then
  if [ ! -f "$AGENT" ]; then
    /usr/bin/osascript -e 'display dialog "Nuskha is not installed on this Mac account. Open \"Install Nuskha\" again." with title "Nuskha" buttons {"OK"} default button 1 with icon stop' >/dev/null 2>&1
    exit 1
  fi
  launchctl kickstart -k "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 \
    || launchctl bootstrap "gui/$UID_NUM" "$AGENT" >/dev/null 2>&1 \
    || launchctl load -w "$AGENT" >/dev/null 2>&1
  for _ in $(seq 1 60); do up && break; sleep 1; done
fi

# Its own window (like an app) when Chrome, Edge or Brave is on this Mac; otherwise Safari.
for b in "Google Chrome" "Microsoft Edge" "Brave Browser"; do
  if [ -d "/Applications/$b.app" ] || [ -d "$HOME/Applications/$b.app" ]; then
    open -na "$b" --args --app="$URL" --user-data-dir="$NUSKHA/window" --no-first-run --no-default-browser-check
    exit 0
  fi
done
open -a Safari "$URL" 2>/dev/null || open "$URL"
