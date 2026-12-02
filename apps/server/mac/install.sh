#!/bin/bash
# Install Nuskha __VERSION__ on this Mac (double-click "Install Nuskha").
#   Program:  ~/Library/Application Support/Nuskha   (an update keeps data, backups and settings)
#   App:      /Applications/Nuskha.app (or ~/Applications), and a Nuskha icon on the Desktop
#   Starts with the Mac and restarts by itself (launchd). No admin password is needed.
set -u

LABEL="pk.nuskha.server"
SRC="$(cd "$(dirname "$0")/../Resources/payload" && pwd)"
NUSKHA="$HOME/Library/Application Support/Nuskha"
AGENT="$HOME/Library/LaunchAgents/$LABEL.plist"
URL="http://localhost:5199"
UID_NUM="$(id -u)"

dialog() {  # dialog "message" "note|stop"
  /usr/bin/osascript - "$1" "$2" <<'OSA' >/dev/null 2>&1
on run argv
  set msg to item 1 of argv
  if item 2 of argv is "stop" then
    display dialog msg with title "Nuskha" buttons {"OK"} default button 1 with icon stop
  else
    display dialog msg with title "Nuskha" buttons {"OK"} default button 1 with icon note
  end if
end run
OSA
}
fail() { dialog "Nuskha could not be installed.

$1

Please send a photo of this message to Nuskha." stop; exit 1; }

[ -d "$SRC/program" ] || fail "The installer is incomplete. Download Nuskha for Mac again."

# 1. Stop a Nuskha that is already running (this is an update).
launchctl bootout "gui/$UID_NUM/$LABEL" >/dev/null 2>&1 || true
launchctl unload "$AGENT" >/dev/null 2>&1 || true
pkill -f "Nuskha/medflow-server.mjs" >/dev/null 2>&1 || true
sleep 1

# 2. The program. The pharmacy's data, backups, settings and logs are never touched.
mkdir -p "$NUSKHA" "$NUSKHA/logs" || fail "Could not make the Nuskha folder."
for item in "$SRC/program/"*; do
  name="$(basename "$item")"
  case "$name" in data|backups|logs|config.json|backup-key.txt|updates) continue ;; esac
  rm -rf "$NUSKHA/$name"
  cp -R "$item" "$NUSKHA/" || fail "Could not copy $name."
done
chmod 755 "$NUSKHA/node/node" || fail "Could not prepare Node."
/usr/bin/xattr -dr com.apple.quarantine "$NUSKHA" >/dev/null 2>&1 || true
"$NUSKHA/node/node" --version >/dev/null 2>&1 || fail "This Nuskha is for a different Mac chip. Download the other one (Apple chip or Intel) from the Nuskha website."

# 3. The Nuskha app, in Applications.
APPS="/Applications"
if [ ! -w "$APPS" ]; then APPS="$HOME/Applications"; mkdir -p "$APPS"; fi
rm -rf "$APPS/Nuskha.app"
cp -R "$SRC/Nuskha.app" "$APPS/" || fail "Could not put Nuskha in Applications."
chmod 755 "$APPS/Nuskha.app/Contents/MacOS/Nuskha"
/usr/bin/xattr -dr com.apple.quarantine "$APPS/Nuskha.app" >/dev/null 2>&1 || true
touch "$APPS/Nuskha.app"

# 4. Start Nuskha now and every time this Mac starts; restart it if it ever stops.
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$AGENT" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>$NUSKHA/node/node</string>
    <string>$NUSKHA/medflow-server.mjs</string>
  </array>
  <key>WorkingDirectory</key><string>$NUSKHA</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>5</integer>
  <key>StandardOutPath</key><string>$NUSKHA/logs/launchd.log</string>
  <key>StandardErrorPath</key><string>$NUSKHA/logs/launchd.log</string>
</dict>
</plist>
PLIST
launchctl bootstrap "gui/$UID_NUM" "$AGENT" >/dev/null 2>&1 || launchctl load -w "$AGENT" >/dev/null 2>&1 || fail "Could not start Nuskha."

# 5. A Nuskha icon on the Desktop.
rm -f "$HOME/Desktop/Nuskha" >/dev/null 2>&1
ln -s "$APPS/Nuskha.app" "$HOME/Desktop/Nuskha" >/dev/null 2>&1 || true

# 6. Wait until Nuskha answers (first start sets up its database: up to a minute).
ok=0
for _ in $(seq 1 90); do
  if /usr/bin/curl -sf -m 2 "$URL/api/status" >/dev/null 2>&1; then ok=1; break; fi
  sleep 1
done
[ "$ok" = 1 ] || fail "Nuskha did not start. Restart the Mac and open Nuskha from the Desktop. If it still does not open, send the file ~/Library/Application Support/Nuskha/logs/launchd.log to Nuskha."

open "$APPS/Nuskha.app"
dialog "Nuskha __VERSION__ is installed.

Open it any time from the Nuskha icon on your Desktop (or Launchpad). It starts by itself whenever this Mac starts.

Other computers in the shop can use it too: Nuskha → Settings shows the address." note
exit 0
