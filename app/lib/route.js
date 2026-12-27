'use strict';
// Decides what the big button does for a game. Pure, so every case is testable.

const ACTIVE = new Set(['queued', 'running', 'paused']);

function findInstalled(game, games = []) {
  const ids = new Set(game.ids);
  return games.find((g) => ids.has(g.storeId) || ids.has(g.offerProductId)) || null;
}

function findDownload(game, downloads = []) {
  const ids = new Set(game.ids);
  return downloads.find((d) => ACTIVE.has(d.status) && d.kind !== 'content' && ids.has(d.productId)) || null;
}

/** Whether the engine would start this install. It says so itself for a "staged" one: see staged.js. */
function startable(game) {
  return !!game && (game.installState === 'ready' || (game.installState === 'staged' && game.launchAvailable === true));
}

/** 0 to 1, or null while the engine is still working out the size. After a restart it only knows what is done, so `about` fills in. */
function progressOf(download, about) {
  if (!download) return null;
  const done = download.downloadedBytes, total = download.totalBytes || (download.status === 'paused' && about);
  return done >= 0 && total > 0 ? Math.min(1, done / total) : null;
}
/** What the engine would accept right now. */
function controlsOf(download) {
  if (!download || download.cancelling || download.controlPending) return [];
  return [download.status === 'running' && download.canPause && 'pause', download.status === 'paused' && 'resume', download.canCancel && 'cancel'].filter(Boolean);
}

/**
 * @returns {{primary:string, secondary:string[], note:string, installed:object|null, download:object|null, progress:number|null}}
 * Actions: play | cloud | install | originals | downloads | remove | buy | none
 * A game marked `shop` is neither in Game Pass nor owned, so it can only be bought.
 * One marked `original` is an original Xbox game. The usual engine cannot start its PC version (`emulated`), and the
 * action "originals" gets the one that can. With that engine, index() in ui/pages.js puts `emulated` in place of `pc`.
 */
function decide(game, state) {
  const installed = findInstalled(game, state.games);
  const download = findDownload(game, state.downloads);
  const progress = progressOf(download, game.pc && game.pc.bytes);
  const online = state.online !== false;
  const cloud = !!game.cloud && online;
  const result = (primary, secondary, note) => ({ primary, secondary: secondary.filter(Boolean), note, installed, download, progress });

  if (startable(installed) && !installed.updateIncomplete && !(download && download.kind === 'update')) {
    return result('play', [cloud && 'cloud', 'remove'], 'Installed on this device');
  }
  if (download) {
    const verb = download.status === 'paused' ? 'Download paused' : download.status === 'queued' ? (download.waiting === false ? 'Preparing the download' : 'Waiting to download') : 'Downloading';
    return cloud
      ? result('cloud', ['downloads'], `${verb}. Play it from the cloud while you wait.`)
      : result('downloads', [], verb);
  }
  if (installed && installed.installState === 'staged') {
    return result(cloud ? 'cloud' : 'none', ['remove'], `Downloaded, but it cannot start on this device yet${cloud ? '. Play it from the cloud' : ''}`);
  }
  if (installed) return result('downloads', [cloud && 'cloud', 'remove'], 'This install is not finished');
  if (!online) return result('none', [], game.pc ? 'Connect to the internet to install this game' : 'Cloud games need an internet connection');
  if (game.shop) {
    const free = game.price && game.price.now === 0;
    return result('buy', [], free ? 'Free to play' : game.cloud ? 'Not in Game Pass. You can stream it once you own it' : 'Not in Game Pass');
  }
  const canInstall = !!game.pc && state.downloadsEnabled !== false;
  const buy = !game.owned && game.price && game.price.now > 0 && 'buy';
  const blocked = canInstall && !!game.pc.blocked;
  const originals = !game.pc && !!game.emulated && state.downloadsEnabled !== false && !!(state.originals && state.originals.available) && 'originals';
  if (cloud) return result('cloud', [canInstall && 'install', originals, buy], blocked ? 'Play it from the cloud' : canInstall || originals ? 'Play now, or install it on this device' : game.original ? 'Plays from the cloud. It cannot be installed here' : game.pc ? 'Play it from the cloud. To install it, turn on PC game downloads in Settings' : 'Cloud only');
  if (blocked) return result('none', ['install', buy], 'Its anti-cheat blocks SteamOS');
  if (canInstall) return result('install', [buy], 'Download only');
  if (originals) return result('originals', [buy], 'An original Xbox game, download only');
  return result('none', [], game.pc || (game.emulated && state.downloadsEnabled === false) ? 'Downloads are turned off' : game.original ? 'This original Xbox game cannot be installed here' : game.owned ? 'You own it, but it only runs on an Xbox console' : 'Not available on this device');
}

/** Picks the library with the most free space that fits; keeps the default when it fits. */
function pickLibrary(plan, need) {
  const rows = ((plan.gameLibraries && plan.gameLibraries.locations) || []).filter((l) => l.available !== false);
  const room = (l) => (l.availableBytes ?? (l.id === 'default' ? plan.availableBytes : undefined) ?? Infinity);
  const fits = rows.filter((l) => !need || room(l) > need * 1.02);
  return fits.find((l) => l.default) || fits.sort((a, b) => room(b) - room(a))[0] || null;
}

/** Microsoft's own names for the genres worth browsing. Left out: Other, Tools, Word. */
const GENRES = ['Action & adventure', 'Role playing', 'Shooter', 'Simulation', 'Strategy', 'Platformer', 'Family & kids', 'Sports', 'Racing & flying',
  'Classics', 'Puzzle & trivia', 'Fighting', 'Card & board', 'Multi-Player Online Battle Arena', 'Music'];

const Route = { GENRES, decide, startable, findInstalled, findDownload, progressOf, controlsOf, pickLibrary };
if (typeof module === 'object') module.exports = Route; // the page loads this file directly
