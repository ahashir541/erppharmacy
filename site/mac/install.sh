#!/bin/bash
# Nuskha for Mac: one-line install from Terminal, with no "Apple could not verify" warning.
#   curl -fsSL https://nuskhapk.vercel.app/mac/install.sh | bash
# Files that Terminal downloads are not marked "from the internet", so macOS does not block them.
# It picks the right build for this Mac (Apple chip or Intel), then runs the same installer as the
# double-click one: Nuskha in ~/Library/Application Support/Nuskha, the app in Applications, an icon
# on the Desktop, and Nuskha starts with the Mac. No admin password. Data is kept on an update.
set -euo pipefail

SITE="https://nuskhapk.vercel.app"
case "$(uname -m)" in
  arm64) ZIP="Nuskha-Mac-AppleChip.zip"; CHIP="Apple chip" ;;
  *)     ZIP="Nuskha-Mac-Intel.zip";     CHIP="Intel" ;;
esac

echo ""
echo "  Nuskha for Mac ($CHIP)"
echo "  Downloading… (about 60 MB)"
TMP="$(mktemp -d /tmp/nuskha.XXXXXX)"
trap 'rm -rf "$TMP"' EXIT
curl -fL --progress-bar -o "$TMP/nuskha.zip" "$SITE/download/$ZIP"

echo "  Unpacking…"
/usr/bin/ditto -x -k "$TMP/nuskha.zip" "$TMP/x"
/usr/bin/xattr -dr com.apple.quarantine "$TMP/x" 2>/dev/null || true

INSTALLER="$TMP/x/Nuskha for Mac/Install Nuskha.app/Contents/MacOS/install"
if [ ! -f "$INSTALLER" ]; then
  echo "  The download looks incomplete. Please run the command again."
  exit 1
fi
chmod +x "$INSTALLER"
echo "  Installing…"
/bin/bash "$INSTALLER"
echo ""
echo "  Done. Nuskha is on your Desktop and in Applications, and opens by itself."
echo ""
