'use strict';
// Original Xbox games come to PC in a package the usual engine can download but not start yet. It lists them
// as "staged", and it does not delete them. So taking one off the device is up to PassDeck. An engine that
// can start them still lists them as "staged", with launchAvailable set.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const isStaged = (game) => !!game && game.installState === 'staged';

/** The folder to delete, but only if it is what the engine says: one game's own folder, directly in a game library. */
async function stagedFolder(game, libraries = []) {
  const real = (p) => fs.promises.realpath(p).catch(() => null);
  const folder = isStaged(game) && typeof game.path === 'string' && path.isAbsolute(game.path) ? await real(game.path) : null;
  const roots = await Promise.all(libraries.filter((l) => typeof l.path === 'string' && path.isAbsolute(l.path)).map((l) => real(l.path)));
  const isFolder = async (p) => (await fs.promises.lstat(p).catch(() => null))?.isDirectory() === true; // a link is not
  if (!folder || !roots.includes(path.dirname(folder)) || !await isFolder(game.path) || !await isFolder(path.join(folder, '.nexus-msixvc2'))) {
    throw new Error('The files of this game are not where they should be, so nothing was deleted.');
  }
  return folder;
}

/** Takes the game out of the engine's lists first. Otherwise it would come back as a failed download. */
async function removeStaged(request, game, libraries) {
  const folder = await stagedFolder(game, libraries);
  await request('remove-game', game.id, 'library');
  await request('remove-download', game.id).catch(() => {}); // not in that list any more
  await fs.promises.rm(folder, { recursive: true });
}

/**
 * Whether the saves of these games survive being synced with an Xbox has never been tried. So they stay on this device:
 * a try here must not harm a save from there. The engine does not start the game if it cannot promise that.
 */
async function keepSavesHere(request, game) {
  if (isStaged(game) && game.cloudSavesDisabled !== true) await request('update-game', game.id, { cloudSavesDisabled: true });
}

/**
 * While such a game runs, its unpacked programs lie in a folder beside it. The engine deletes that folder afterwards,
 * but when it was closed first, only at the next start of a game. So PassDeck looks too. A running game holds the lock
 * of its folder; that one stays, and so does a folder without a lock. Says how many of them are still in use.
 */
async function sweepViews(libraries = [], places = [os.tmpdir()]) {
  let used = 0;
  if (process.platform !== 'linux') return used;
  for (const place of new Set([...libraries.map((l) => l.path).filter((p) => typeof p === 'string' && path.isAbsolute(p)), ...places])) {
    for (const entry of await fs.promises.readdir(place, { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory() || !/^\.?xodus-chain-[A-Za-z0-9]+$/.test(entry.name)) continue;
      const view = path.join(place, entry.name), lock = `${view}.lock`;
      const [own, marker] = await Promise.all([view, lock].map((p) => fs.promises.lstat(p).catch(() => null)));
      if (!own || !marker || !marker.isFile() || own.uid !== process.getuid()) continue;
      await new Promise((resolve) => { execFile('flock', ['-n', '-E', '75', lock, 'rm', '-rf', '--', view, lock], (error) => { if (error && error.code === 75) used++; resolve(); }); });
    }
  }
  return used;
}

module.exports = { isStaged, stagedFolder, removeStaged, keepSavesHere, sweepViews };
