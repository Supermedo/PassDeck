'use strict';
// Original Xbox games come to PC in a package the usual engine can download but not start yet. It lists them
// as "staged", and it does not delete them. So taking one off the device is up to PassDeck. An engine that
// can start them still lists them as "staged", with launchAvailable set.
const fs = require('node:fs');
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

module.exports = { isStaged, stagedFolder, removeStaged };
