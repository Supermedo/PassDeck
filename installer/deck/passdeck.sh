#!/bin/bash
# Started by Steam in Gaming Mode.
data="${XDG_DATA_HOME:-$HOME/.local/share}/passdeck"

# Steam injects its overlay and its own old libraries. Chromium must not load either;
# the download engine is told, so it can give games the overlay back.
case "${LD_PRELOAD:-}" in *gameoverlayrenderer*) export NEXUS_STEAM_OVERLAY_FILTERED=1 ;; esac
unset LD_PRELOAD LD_LIBRARY_PATH

export DISPLAY="${DISPLAY:-:0}"
cd "$data" || exit 1
exec "$data/electron/electron" "$data/app" "$@" >"$data/last-run.log" 2>&1
