'use strict';
// Small SteamOS helpers: sign-in browser (Flatpak), storage and the Steam keyboard.
const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const FLATPAK = '/usr/bin/flatpak';
// Same list the engine accepts, best first. Any one of them will do.
const BROWSERS = [
  'org.chromium.Chromium', 'com.google.Chrome', 'com.microsoft.Edge', 'com.brave.Browser',
  'com.vivaldi.Vivaldi', 'com.opera.Opera', 'org.mozilla.firefox', 'io.gitlab.librewolf-community',
];
const NAMES = {
  'org.chromium.Chromium': 'Chromium', 'com.google.Chrome': 'Google Chrome', 'com.microsoft.Edge': 'Microsoft Edge',
  'com.brave.Browser': 'Brave', 'com.vivaldi.Vivaldi': 'Vivaldi', 'com.opera.Opera': 'Opera',
  'org.mozilla.firefox': 'Firefox', 'io.gitlab.librewolf-community': 'LibreWolf',
};

function parseBrowsers(text) {
  const rows = text.split('\n').map((line) => line.trim().split(/\s+/))
    .filter(([where, app, arch, branch]) => (where === 'user' || where === 'system') && BROWSERS.includes(app) && arch && branch)
    .map(([where, app, arch, branch]) => ({ key: `flatpak:${where}:${app}:${arch}:${branch}`, app, name: NAMES[app] }));
  return rows.sort((a, b) => BROWSERS.indexOf(a.app) - BROWSERS.indexOf(b.app));
}

function run(file, args, options = {}) {
  return new Promise((resolve, reject) => execFile(file, args, { timeout: 15000, maxBuffer: 1 << 20, ...options },
    (error, stdout) => (error ? reject(error) : resolve(stdout))));
}

async function listBrowsers() {
  if (!fs.existsSync(FLATPAK)) return [];
  try { return parseBrowsers(await run(FLATPAK, ['list', '--app', '--columns=installation,application,arch,branch'])); }
  catch { return []; }
}

/** Installs Chromium for this user only. No root, nothing on the read-only system image. */
async function installBrowser(onLine) {
  if (!fs.existsSync(FLATPAK)) throw new Error('Flatpak is not available on this system.');
  await run(FLATPAK, ['remote-add', '--user', '--if-not-exists', 'flathub', 'https://dl.flathub.org/repo/flathub.flatpakrepo'], { timeout: 60000 });
  await new Promise((resolve, reject) => {
    const child = spawn(FLATPAK, ['install', '--user', '--noninteractive', '-y', 'flathub', 'org.chromium.Chromium'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let last = '';
    const read = (chunk) => {
      const line = chunk.toString().split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean).pop();
      if (line) { last = line; onLine(line.slice(0, 120)); }
    };
    child.stdout.on('data', read);
    child.stderr.on('data', read);
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(last || `Flatpak stopped with code ${code}.`))));
  });
}

const unescapeMount = (s) => s.replace(/\\([0-7]{3})/g, (_, o) => String.fromCharCode(parseInt(o, 8)));

function parseMounts(text) {
  return text.split('\n').map((line) => line.split(' ')).filter((f) => f.length > 3)
    .map(([, dir, type, flags]) => ({ dir: unescapeMount(dir), type, flags: flags.split(',') }))
    .filter((m) => m.dir.startsWith('/run/media/') && !m.flags.includes('ro') && !/^(vfat|exfat|ntfs|fuseblk|ntfs3)$/.test(m.type));
}

/** Removable drives that can hold games (Linux file systems only; Wine prefixes need them). */
async function removableDrives() {
  let mounts;
  try { mounts = parseMounts(await fs.promises.readFile('/proc/mounts', 'utf8')); } catch { return []; }
  const out = [];
  for (const { dir } of mounts) {
    try {
      await fs.promises.access(dir, fs.constants.W_OK);
      const s = await fs.promises.statfs(dir);
      out.push({ dir, name: path.basename(dir), free: s.bavail * s.bsize, games: path.join(dir, 'PassDeck') });
    } catch { /* not ours to write */ }
  }
  return out;
}

/**
 * Asks Steam to show its on-screen keyboard, clear of the given field. `mode` is Steam's layout:
 * 0 one line, 1 several lines, 2 e-mail, 3 numbers. It goes through Steam's own
 * pipe, like Valve's steam-runtime-steam-remote; running `steam` could start a second Steam where
 * Steam itself is sandboxed.
 */
function steamKeyboard({ x, y, width, height, mode }, env = process.env) {
  if (!env.SteamGameId) return false;
  const n = (v) => Math.max(0, Math.min(100000, Math.round(Number(v) || 0)));
  try {
    const pipe = fs.openSync(path.join(env.HOME, '.steam/steam.pipe'), fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
    try { fs.writeSync(pipe, `'steam' 'steam://open/keyboard?XPosition=${n(x)}&YPosition=${n(y)}&Width=${n(width)}&Height=${n(height)}&Mode=${[1, 2, 3].includes(mode) ? mode : 0}'\n`); } finally { fs.closeSync(pipe); }
    return true;
  } catch { return false; }
}

module.exports = { listBrowsers, installBrowser, parseBrowsers, parseMounts, removableDrives, steamKeyboard };
