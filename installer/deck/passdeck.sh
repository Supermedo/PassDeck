#!/bin/bash
# Started by Steam in Gaming Mode. First puts a downloaded update in place. If the new version does
# not come up, the one before it is put back.
data="${XDG_DATA_HOME:-$HOME/.local/share}/passdeck"
cd "$data" || exit 1

# Steam injects its overlay and its own old libraries. Chromium must not load either;
# the download engine is told, so it can give games the overlay back.
case "${LD_PRELOAD:-}" in *gameoverlayrenderer*) export NEXUS_STEAM_OVERLAY_FILTERED=1 ;; esac
unset LD_PRELOAD LD_LIBRARY_PATH
export DISPLAY="${DISPLAY:-:0}"

# next/      a complete update: folders, and this script, that replace the ones of the same name
# previous/  what an update replaced, until the new version has shown its first page
# trial      there until then; counts how often the new version was started
# Every step can be repeated, so losing power halfway does no harm.
put_update() {
  if [ ! -e next/begun ]; then
    rm -rf previous trial
    mkdir previous && cp -p bin/passdeck previous/passdeck && : >next/begun || return
  fi
  local part
  for part in electron engine app; do
    [ -d "next/$part" ] || continue
    [ ! -e "$part" ] || mv -T "$part" "previous/$part" || return
    mv -T "next/$part" "$part" || return
  done
  echo 0 >trial
  [ ! -e next/passdeck ] || mv -f next/passdeck bin/passdeck || return
  rm -rf next
}

put_back() {
  if [ "$(cat trial 2>/dev/null)" != back ]; then
    cp last-run.log failed-update.log 2>/dev/null
    sed -n 's/^ *"version": *"\([0-9.]*\)".*/\1/p' app/package.json | head -n 1 >skipped
    echo back >trial
  fi
  local part
  for part in electron engine app; do
    [ -d "previous/$part" ] || continue
    rm -rf "${part:?}"
    mv -T "previous/$part" "$part"
  done
  [ ! -e previous/passdeck ] || mv -f previous/passdeck bin/passdeck
  rm -rf previous next trial
}

again() { exec 9>&-; exec "$data/bin/passdeck" "$@"; }

# Files are only exchanged while no other PassDeck is open.
alone=
exec 9>running
if flock -n 9; then
  alone=1
  if [ -d next/app ] || [ -e next/begun ]; then put_update || put_back; again "$@"; fi
  if [ -e trial ]; then
    starts="$(cat trial)"
    case "$starts" in
      0 | 1) echo $((starts + 1)) >trial ;;
      *) put_back; again "$@" ;;
    esac
  fi
fi
flock -s 9

rm -f restart
"$data/electron/electron" "$data/app" "$@" >"$data/last-run.log" 2>&1 9>&- &
app=$!
stopped=
trap 'stopped=1; kill -TERM "$app" 2>/dev/null' TERM INT HUP

hung=
if [ -n "$alone" ] && [ -e trial ]; then
  patience="${PASSDECK_PATIENCE:-60}"
  while [ -e trial ] && kill -0 "$app" 2>/dev/null && [ -z "$stopped" ]; do
    if [ "$patience" -le 0 ]; then
      hung=1
      kill -TERM "$app"
      for _ in 1 2 3 4 5; do sleep 1; kill -0 "$app" 2>/dev/null || break; done
      kill -KILL "$app" 2>/dev/null
      break
    fi
    patience=$((patience - 1))
    sleep 1
  done
fi
while :; do # a signal ends the wait before PassDeck has closed
  wait "$app"
  code=$?
  kill -0 "$app" 2>/dev/null || break
done

if [ -z "$stopped" ]; then
  if [ -n "$alone" ] && [ -e trial ] && { [ -n "$hung" ] || [ "$code" != 0 ]; }; then put_back; again "$@"; fi
  if [ -e restart ]; then again; fi # PassDeck asked for it, to use an update now
fi
exit "$code"
