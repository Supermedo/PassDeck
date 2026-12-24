#!/bin/bash
# Installs PassDeck for the current user on SteamOS. No root, no Desktop Mode, nothing
# on the read-only system image. Run by the Windows installer over SSH; also works
# from any shell:  install.sh [install|prepare|add-devkit|remove]
# "prepare" is for PassDeck's own updates: it builds this version beside the running one, and
# passdeck.sh puts it in place at the next start.
# Exit code 3: installed, but Steam did not confirm the new library entry.
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source="$(cd "$here/../.." && pwd)"
share="${XDG_DATA_HOME:-${HOME:?}/.local/share}"
data="${share:?}/passdeck"
entry="$share/applications/passdeck.desktop"

# Fixed versions and checksums. A download that does not match is thrown away.
electron_version=45.8.2
electron_url="https://github.com/electron/electron/releases/download/v$electron_version/electron-v$electron_version-linux-x64.zip"
electron_sha=fac4e412c83c71d4fe78c098aba46486db84e76e7511bce28dfe914ee2c737a3
engine_version=0.6.4
engine_url="https://github.com/domsvoboda/nexus-launcher/releases/download/native-v$engine_version/Nexus-x86_64.AppImage"
engine_sha=6e9b3ac063951e2a81dc6a2852d78288487b5383f5d50b3a610e99bf05f106eb

say() { printf '  %s\n' "$*"; }
fail() { printf 'Problem: %s\n' "$*" >&2; exit 1; }
checksum() { sha256sum "$1" 2>/dev/null | cut -d' ' -f1; }

fetch() { # url sha256 file
  curl -fL --proto '=https' --retry 3 --connect-timeout 20 --progress-bar -o "$3" "$1" || fail "download failed: $1"
  [ "$(checksum "$3")" = "$2" ] || { rm -f "$3"; fail "the download did not match its checksum: $1"; }
}

unpack() { # zip folder
  if command -v bsdtar >/dev/null; then bsdtar -xf "$1" -C "$2"
  elif command -v unzip >/dev/null; then unzip -q "$1" -d "$2"
  else python3 -m zipfile -e "$1" "$2"; fi
}

# Everything is built under $work and then moved into place, so an interrupted run never
# leaves a half-written app behind.
work="$data/update"
build() {
  [ "$(id -u)" != 0 ] || [ -n "${PASSDECK_ALLOW_ROOT:-}" ] || fail "run this as your normal user, not as root"
  [ "$(uname -m)" = x86_64 ] || fail "this needs a 64-bit x86 device"
  mkdir -p "$data/bin"
  chmod 700 "$data"
  exec 8>"$data/update.lock"
  flock -n 8 || fail "PassDeck is getting another update ready. Try again in a few minutes."
  rm -rf "${data:?}/update"
  mkdir "$work"

  local new_electron= room=200
  if [ "$(cat "$data/electron/version" 2>/dev/null || true)" != "$electron_version" ]; then new_electron=1 room=1500; fi
  [ "$(df --output=avail -m "$data" | tail -1)" -gt "$room" ] || fail "about $room MB of free space is needed"
  if [ -n "$new_electron" ]; then
    say "Downloading Electron $electron_version (124 MB)"
    fetch "$electron_url" "$electron_sha" "$work/electron.zip"
    mkdir "$work/electron"
    unpack "$work/electron.zip" "$work/electron"
    rm "$work/electron.zip"
    chmod +x "$work"/electron/{electron,chrome_crashpad_handler,chrome-sandbox} # Python's unzip drops this
  fi
  if [ "$(checksum "$data/engine/Nexus-x86_64.AppImage" || true)" != "$engine_sha" ]; then
    say "Downloading Nexus Launcher $engine_version (20 MB)"
    mkdir "$work/engine"
    fetch "$engine_url" "$engine_sha" "$work/engine/Nexus-x86_64.AppImage"
    chmod +x "$work/engine/Nexus-x86_64.AppImage"
  fi
  say "Copying PassDeck"
  cp -r "$source/app" "$work/app"
  install -m 755 "$here/passdeck.sh" "$work/passdeck"
}

prepare_update() {
  build
  bash -n "$work/passdeck" || fail "the new start script is damaged"
  sync -f "$work" 2>/dev/null || sync
  rm -rf "${data:?}/next"
  mv "$work" "$data/next"
  say "Ready for the next start"
}

install_all() {
  build
  local part
  for part in electron engine app; do
    [ -d "$work/$part" ] || continue
    if [ -e "$data/$part" ]; then mv "$data/$part" "$work/old-$part"; fi
    mv "$work/$part" "$data/$part"
  done
  mv -f "$work/passdeck" "$data/bin/passdeck"
  # This version counts, not one that PassDeck had downloaded or was still trying out.
  rm -rf "${data:?}"/{update,next,previous,trial,skipped}
  mkdir -p "$share/applications"
  cat >"$entry" <<DESKTOP
[Desktop Entry]
Type=Application
Name=PassDeck
Comment=Game Pass from the cloud or installed
Exec=$data/bin/passdeck
Icon=$data/app/ui/icon.png
Terminal=false
Categories=Game;
DESKTOP
  chmod 644 "$entry"

  say "Adding PassDeck to Steam"
  python3 "$source/app/lib/steam.py" add "$entry" "$data/bin/passdeck" "$here/art"
  python3 "$source/app/lib/steam.py" art "$data/bin/passdeck" "$data/steam"
}

remove_all() {
  pkill -u "$(id -u)" -f "^$data/electron/electron " 2>/dev/null || true
  rm -rf "${share:?}/passdeck"
  rm -f "$entry" "${HOME:?}"/devkit-game/PassDeck-{argv,settings}.json
  rmdir "${HOME:?}/devkit-game/PassDeck" 2>/dev/null || true
  say "PassDeck is removed. Installed games are still in $share/nexus."
  say "In Steam, open PassDeck and every game you added from it, then the gear button, Manage,"
  say "and remove them from the library."
}

case "${1:-install}" in
  install) install_all ;;
  prepare) prepare_update ;;
  add-devkit) python3 "$source/app/lib/steam.py" add-devkit "$data/bin/passdeck" ;;
  remove) remove_all ;;
  *) fail "unknown command: $1" ;;
esac
