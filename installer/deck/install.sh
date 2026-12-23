#!/bin/bash
# Installs PassDeck for the current user on SteamOS. No root, no Desktop Mode, nothing
# on the read-only system image. Run by the Windows installer over SSH; also works
# from any shell:  install.sh [install|add-devkit|remove]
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

# Every folder is prepared under $work and then moved into place, so an interrupted
# update never leaves a half-written app behind.
work="$data/update"
swap() { # name
  if [ -e "$data/$1" ]; then mv "$data/$1" "$work/old-$1"; fi
  mv "$work/$1" "$data/$1"
}

install_all() {
  [ "$(id -u)" != 0 ] || [ -n "${PASSDECK_ALLOW_ROOT:-}" ] || fail "run this as your normal user, not as root"
  [ "$(uname -m)" = x86_64 ] || fail "this needs a 64-bit x86 device"
  mkdir -p "$data/bin" "$data/engine" "$share/applications"
  chmod 700 "$data"
  rm -rf "${data:?}/update"
  mkdir "$work"
  [ "$(df --output=avail -k "$data" | tail -1)" -gt 1500000 ] || fail "about 1.5 GB of free space is needed"

  if [ "$(cat "$data/electron/version" 2>/dev/null || true)" != "$electron_version" ]; then
    say "Downloading Electron $electron_version (124 MB)"
    fetch "$electron_url" "$electron_sha" "$work/electron.zip"
    mkdir "$work/electron"
    unpack "$work/electron.zip" "$work/electron"
    chmod +x "$work"/electron/{electron,chrome_crashpad_handler,chrome-sandbox} # Python's unzip drops this
    swap electron
  fi
  if [ "$(checksum "$data/engine/Nexus-x86_64.AppImage" || true)" != "$engine_sha" ]; then
    say "Downloading Nexus Launcher $engine_version (20 MB)"
    fetch "$engine_url" "$engine_sha" "$work/engine"
    chmod +x "$work/engine"
    mv "$work/engine" "$data/engine/Nexus-x86_64.AppImage"
  fi

  say "Copying PassDeck"
  cp -r "$source/app" "$work/app"
  swap app
  install -m 755 "$here/passdeck.sh" "$data/bin/passdeck"
  rm -rf "${data:?}/update"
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
  add-devkit) python3 "$source/app/lib/steam.py" add-devkit "$data/bin/passdeck" ;;
  remove) remove_all ;;
  *) fail "unknown command: $1" ;;
esac
