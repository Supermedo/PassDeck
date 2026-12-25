'use strict';
// In Gaming Mode, Steam lets its games hand their picture straight to the screen, with a small Vulkan layer. The
// engine starts games in a clean environment, so they lose that and take the way round over X11, which offers fewer
// picture formats. DOOM: The Dark Ages shows a black screen there with Frame Generation on. So PassDeck passes on what
// Steam gave it, as part of the game's start settings, which is where the engine takes such things.
const fs = require('node:fs');
const path = require('node:path');
const { isStaged } = require('./staged');

const OURS = /^ENABLE_GAMESCOPE_WSI=1 GAMESCOPE_WAYLAND_DISPLAY=[\w.-]+ /;

/** What a game's start settings need in front to use the direct way, or '' where Steam does not offer it. */
function directWay(env, exists = fs.existsSync) {
  const screen = env.GAMESCOPE_WAYLAND_DISPLAY || '';
  if (env.ENABLE_GAMESCOPE_WSI !== '1' || !/^[\w.-]+$/.test(screen) || !env.XDG_RUNTIME_DIR || !exists(path.posix.join(env.XDG_RUNTIME_DIR, screen))) return '';
  return `ENABLE_GAMESCOPE_WSI=1 GAMESCOPE_WAYLAND_DISPLAY=${screen} `;
}

/** The start settings with that part added, renewed or (for '') taken out again. The player's own ones stay. */
function withWay(options, way) {
  const own = options.replace(OURS, '');
  if (/\b(EN|DIS)ABLE_GAMESCOPE_WSI=/.test(own)) return own; // the player decided
  if (way) return way + (own || '%command%');
  return own !== options && own === '%command%' ? '' : own;
}

/** Before a start. A game must also start when this cannot be set, so it never throws. Says whether it changed something. */
async function setWay(request, game, way) {
  // Original Xbox games draw through an emulator, which has only been tried the other way.
  if (!game || isStaged(game)) return false;
  const tools = game.launchTools || {}, now = tools.launchOptions || '', next = withWay(now, way);
  if (next === now) return false;
  return request('update-game', game.id, { launchTools: { ...tools, launchOptions: next } }).then(() => true, () => false);
}

module.exports = { directWay, withWay, setWay };
