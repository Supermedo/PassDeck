'use strict';
// Single games in the Steam library. steam.py does the talking to Steam; this prepares each
// game's folder (what to start, plus pictures) and reads it back when Steam starts the game.
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { art, PRODUCT } = require('./catalog');

const SCRIPT = path.join(__dirname, 'steam.py');
// Steam's own sizes: library cover, wide cover, page header, list icon.
const PICTURES = [['portrait', ['poster', 'tile'], 600, 900], ['wide', ['hero', 'tile', 'poster'], 920, 430], ['hero', ['hero', 'tile'], 1920, 620], ['icon', ['tile', 'poster'], 256, 256]];

/** The product id in `passdeck --play=<id>`, or null. */
function playArgument(argv) {
  const found = argv.map((a) => /^--play=([A-Z0-9]{12})$/.exec(a)).find(Boolean);
  return found ? found[1] : null;
}

/** Only the fields a later start needs, whatever the caller sent. */
function clean(game) {
  const id = (v) => (PRODUCT.test(v) ? v : null);
  if (!game || !id(game.id) || typeof game.title !== 'string' || !game.title.trim()) throw new Error('Unknown game');
  const picture = (url) => art({ uri: typeof url === 'string' ? url : '' });
  const part = (p, extra) => (p && id(p.id) ? { id: p.id, ...extra } : null);
  return {
    id: game.id, ids: [...new Set([game.id, ...(Array.isArray(game.ids) ? game.ids : [])])].filter(id).slice(0, 8), title: game.title.trim().slice(0, 200),
    publisher: String(game.publisher || '').slice(0, 200), categories: [], features: [], released: null, age: null, price: null,
    poster: picture(game.poster), hero: picture(game.hero), tile: picture(game.tile),
    pc: part(game.pc, { bytes: Number(game.pc && game.pc.bytes) || 0, blocked: !!(game.pc && game.pc.blocked) }), cloud: part(game.cloud, { touch: !!(game.cloud && game.cloud.touch) }),
  };
}

class SteamLibrary {
  constructor({ dataDir, env = process.env, fetchFn = fetch }) {
    Object.assign(this, { env, fetch: fetchFn, folder: path.join(dataDir, 'steam'), launcher: path.join(dataDir, 'bin/passdeck') });
    this.games = [];
  }
  get available() { return process.platform === 'linux' && fs.existsSync(this.launcher) && fs.existsSync(path.join(this.env.HOME || '/', '.steam/steam.pipe')); }

  #run(...args) {
    return new Promise((resolve, reject) => execFile('/usr/bin/python3', [SCRIPT, ...args], { env: this.env, timeout: 40000 }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      if (error.code === 3) return reject(new Error('Steam did not confirm the new entry. Look under Library, Non-Steam, before you try again.'));
      return reject(new Error((/Problem: (.*)/.exec(stderr) || [])[1] || 'Steam could not be reached.'));
    }));
  }

  async refresh() {
    if (this.available) try { this.games = JSON.parse(await this.#run('list', this.launcher)); } catch { /* keep the last answer */ }
    return this.games;
  }

  async add(input) {
    const game = clean(input);
    if (!this.available) throw new Error('Steam is not running here.');
    const folder = path.join(this.folder, game.id);
    await fs.promises.mkdir(folder, { recursive: true });
    await fs.promises.writeFile(path.join(folder, 'game.json'), JSON.stringify(game));
    await this.#pictures(game);
    await this.#run('add-game', this.launcher, folder, game.id, game.title);
    await this.refresh();
    return { cover: fs.existsSync(path.join(folder, 'portrait.jpg')) };
  }

  /** Fetches the pictures that are not here yet. Returns whether there is a new one. */
  async #pictures(game) {
    const got = await Promise.all(PICTURES.map(async ([name, from, w, h]) => {
      const type = name === 'icon' ? 'png' : 'jpg', file = path.join(this.folder, game.id, `${name}.${type}`);
      if (fs.existsSync(file)) return false;
      for (const url of from.map((k) => game[k]).filter(Boolean)) {
        try {
          const reply = await this.fetch(`${url}?w=${w}&h=${h}&q=90&mode=crop&format=${type}`, { signal: AbortSignal.timeout(15000) });
          const data = Buffer.from(await reply.arrayBuffer());
          // A half-written or empty picture would stay for good, so check it and move it into place whole.
          if (!reply.ok || !(type === 'png' ? data.subarray(1, 4).toString('latin1') === 'PNG' : data[0] === 0xff && data[1] === 0xd8)) continue;
          await fs.promises.writeFile(`${file}.new`, data);
          await fs.promises.rename(`${file}.new`, file);
          return true;
        } catch { /* try the next one; the entry also works without */ }
      }
      return false;
    }));
    return got.includes(true);
  }

  /** Games that were added while a picture could not be fetched get it now. */
  async repair() {
    if (!this.available) return;
    let fresh = false;
    for (const game of this.games.map((id) => this.saved(id)).filter(Boolean)) fresh = await this.#pictures(game) || fresh;
    if (fresh) await this.#run('art', this.launcher, this.folder);
  }

  /** The game that a Steam entry stands for. */
  saved(id) { try { return clean(JSON.parse(fs.readFileSync(path.join(this.folder, id, 'game.json'), 'utf8'))); } catch { return null; } }
}

module.exports = { SteamLibrary, playArgument, clean };
