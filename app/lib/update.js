'use strict';
// New versions of PassDeck, from its releases on GitHub. This part downloads and checks one. The release's own
// install.sh then builds it beside the running version, and bin/passdeck puts it in place at the next start,
// or puts the old version back if the new one does not come up (see installer/deck/passdeck.sh).
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const LATEST = 'https://api.github.com/repos/Supermedo/PassDeck/releases/latest';
const FILES = 'https://github.com/Supermedo/PassDeck/releases/download/';
const EVERY = 6 * 3600e3;
const LARGEST = 64 << 20;
/**
 * Whether the installer set this copy up, so that it may replace itself. The folders are compared as they really are:
 * on Bazzite and its relatives /home is a link to /var/home, and Node gives the running program's folder without links.
 */
function isInstalled(appFolder, dataDir) {
  const real = (folder) => { try { return fs.realpathSync(folder); } catch { return null; } };
  const own = real(appFolder);
  return !!own && own === real(path.join(dataDir, 'app')) && fs.existsSync(path.join(dataDir, 'bin/passdeck'));
}

const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

/** Whether version a comes after version b. */
function newer(a, b) {
  if (!VERSION.test(a) || !VERSION.test(b)) return false;
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = x.findIndex((n, k) => n !== y[k]);
  return i >= 0 && x[i] > y[i];
}

/** Release notes as plain text: they are shown in a small window, not as a web page. */
function plain(text) {
  return String(text || '').replace(/\r/g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#+ */gm, '').replace(/^[*-] +/gm, '• ').replace(/\*\*|`/g, '').replace(/\n{3,}/g, '\n\n').trim().slice(0, 1200);
}

/** What GitHub's reply offers, or null when there is nothing PassDeck can use: a package with GitHub's own checksum. */
function readRelease(data, files = FILES) {
  const version = String((data && data.tag_name) || '').replace(/^v/, '');
  if (!VERSION.test(version) || data.draft || data.prerelease) return null;
  const asset = (Array.isArray(data.assets) ? data.assets : []).find((a) => a && a.name === `passdeck-${version}.tar.gz`);
  const sha = asset && /^sha256:([0-9a-f]{64})$/.exec(asset.digest);
  if (!sha || !String(asset.browser_download_url).startsWith(files) || !(asset.size > 0 && asset.size <= LARGEST)) return null;
  return { version, url: asset.browser_download_url, size: asset.size, sha256: sha[1], notes: plain(data.body) };
}

/** Saves a file whose size and checksum are known. Anything else is an error. `stop` ends it, and so does silence. */
async function download({ fetch: get, url, file, size, sha256, stop, onPercent = () => {} }) {
  let timer = null;
  const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), 30000); };
  const out = await fs.promises.open(file, 'w', 0o600), hash = crypto.createHash('sha256');
  try {
    alive();
    const response = await get(url, { headers: { 'user-agent': 'PassDeck' }, signal: stop.signal });
    if (!response.ok) throw new Error(`GitHub answered with error ${response.status}. Try again later.`);
    let done = 0;
    for await (const chunk of response.body) {
      alive();
      done += chunk.length;
      if (done > size) break;
      hash.update(chunk);
      await out.write(chunk);
      onPercent(Math.floor((done / size) * 100));
    }
    if (done !== size || hash.digest('hex') !== sha256) throw new Error('The download was damaged, so it was not used. Try again.');
  } finally { clearTimeout(timer); await out.close(); }
}

class Updater {
  /** `allowed` says whether this is a good moment for a download that nobody asked for. */
  constructor({ dataDir, current, supported, automatic = () => true, allowed = () => true, onChange = () => {}, fetchFn = fetch, latest = LATEST, files = FILES, now = Date.now }) {
    Object.assign(this, { dataDir, current, supported, automatic, allowed, onChange, fetch: fetchFn, latest, files, now });
    this.release = null; this.busy = false; this.checkedAt = 0; this.child = null; this.stop = null;
    this.state = { status: supported ? 'idle' : 'off', version: null, percent: null, text: null };
    const known = this.#json('release.json') || {};
    this.notes = VERSION.test(known.version) ? { version: known.version, text: String(known.notes || '') } : null;
    const ready = this.#prepared();
    if (supported && ready) this.state = { ...this.state, status: 'ready', version: ready };
  }
  #file(name) { return path.join(this.dataDir, name); }
  #json(name) { try { return JSON.parse(fs.readFileSync(this.#file(name), 'utf8')); } catch { return null; } }
  /** The version that waits for the next start. */
  #prepared() { const { version } = this.#json('next/app/package.json') || {}; return newer(version, this.current) ? version : null; }
  /** A version that was tried and did not start on this device. */
  get skipped() {
    try { const v = fs.readFileSync(this.#file('skipped'), 'utf8').trim(); return newer(v, this.current) ? v : null; } catch { return null; }
  }
  #set(patch) { this.state = { percent: null, text: null, ...patch }; this.onChange(); }

  view() {
    const { notes, state } = this;
    return { ...state, current: this.current, skipped: this.skipped, notes: notes && [this.current, state.version].includes(notes.version) ? notes : null };
  }

  start() {
    if (!this.supported) return;
    setTimeout(() => this.tick(), 15000).unref();
    setInterval(() => this.tick(), 1800e3).unref();
  }
  /** Looks by itself a few times a day. Failing is no news then: the next look comes anyway. */
  async tick() {
    if (!this.supported || this.busy || !this.automatic() || !this.allowed() || (this.checkedAt && this.now() - this.checkedAt < EVERY)) return;
    await this.check().catch((error) => console.error('[update]', error.message));
  }

  /** The player's own press looks again and gives a version that failed here another chance. */
  async check({ asked = false } = {}) {
    if (!this.supported) throw new Error('This copy of PassDeck was not set up by its installer, so it cannot update itself.');
    if (this.busy) return;
    this.busy = true;
    const before = this.state;
    try {
      this.#set({ status: 'checking', version: null });
      const response = await this.fetch(this.latest, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'PassDeck' }, signal: AbortSignal.timeout(20000) });
      if (response.status === 403 || response.status === 429) throw new Error('GitHub gets too many questions from this network right now. Try again in an hour.');
      if (!response.ok && response.status !== 404) throw new Error(`GitHub answered with error ${response.status}. Try again later.`);
      this.release = response.ok ? readRelease(await response.json(), this.files) : null; // 404: no release yet
      this.checkedAt = this.now();
      const { release } = this, ready = this.#prepared();
      if (ready && !(release && newer(release.version, ready))) return this.#set({ status: 'ready', version: ready });
      if (!release || !newer(release.version, this.current)) return this.#set({ status: 'latest', version: null });
      if (this.skipped === release.version && !asked) return this.#set({ status: 'idle', version: null });
      if (!this.automatic()) return this.#set({ status: 'available', version: release.version });
      await this.#fetchRelease(release);
    } catch (error) { this.#failed(error, before, asked); } finally { this.busy = false; }
  }
  /** Downloads the version that a check has found. */
  async install() {
    if (this.busy || !this.release) return;
    this.busy = true;
    const before = this.state;
    try { await this.#fetchRelease(this.release); } catch (error) { this.#failed(error, before, true); } finally { this.busy = false; }
  }
  #failed(error, before, asked) {
    const offline = error instanceof TypeError || error.name === 'TimeoutError' || error.name === 'AbortError';
    const message = offline ? 'GitHub could not be reached. Check the connection and try again.' : error.message;
    // An update that was ready stays ready.
    this.#set(before.status === 'ready' && this.#prepared() ? before : asked ? { status: 'failed', version: null, text: message } : { status: 'idle', version: null });
    throw new Error(message);
  }

  async #fetchRelease({ version, url, size, sha256, notes }) {
    const folder = this.#file('download'), file = path.join(folder, 'passdeck.tar.gz'), unpacked = path.join(folder, 'new');
    await fs.promises.rm(folder, { recursive: true, force: true });
    await fs.promises.mkdir(unpacked, { recursive: true, mode: 0o700 });
    try {
      this.#set({ status: 'downloading', version, percent: 0 });
      this.stop = new AbortController();
      await download({ fetch: this.fetch, url, file, size, sha256, stop: this.stop,
        onPercent: (percent) => { if (percent !== this.state.percent) this.#set({ status: 'downloading', version, percent }); } });
      this.stop = null;
      this.#set({ status: 'preparing', version });
      await this.#run('tar', ['-xzf', file, '-C', unpacked, '--no-same-owner']);
      const inside = JSON.parse(await fs.promises.readFile(path.join(unpacked, 'app/package.json'), 'utf8'));
      if (inside.name !== 'passdeck' || inside.version !== version) throw new Error('The update does not hold the version it promises, so it was not used.');
      // Now and then a version also brings a new Electron or download engine, which takes longer.
      await this.#run('bash', [path.join(unpacked, 'installer/deck/install.sh'), 'prepare'], (text) => this.#set({ status: 'preparing', version, ...text }));
      if (this.#prepared() !== version) throw new Error('The update could not be put together. Try again later.');
      await fs.promises.writeFile(this.#file('release.json'), JSON.stringify({ version, notes }));
      await fs.promises.rm(this.#file('skipped'), { force: true });
      this.notes = { version, text: notes };
      this.#set({ status: 'ready', version });
    } finally { this.stop = null; await fs.promises.rm(folder, { recursive: true, force: true }).catch(() => {}); }
  }

  /** Runs a program and reads what it says: its own lines, and the percentage of curl's progress bar. */
  #run(program, args, onText = () => {}) {
    return new Promise((resolve, reject) => {
      const child = this.child = spawn(program, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
      let problem = '', text = null;
      const read = (chunk) => {
        for (const line of chunk.toString().split(/[\r\n]+/).map((s) => s.trim()).filter(Boolean)) {
          const bar = /(\d{1,3})\.\d%$/.exec(line);
          if (bar) { onText({ text, percent: Math.min(100, Number(bar[1])) }); continue; }
          if (line.startsWith('Problem: ')) problem = line.slice(9);
          else if (/^(Downloading|Copying) /.test(line)) { text = line.slice(0, 120); onText({ text }); }
        }
      };
      child.stdout.on('data', read);
      child.stderr.on('data', read);
      child.on('error', reject);
      child.on('close', (code) => { this.child = null; if (code === 0) resolve(); else reject(new Error(problem ? `${problem[0].toUpperCase()}${problem.slice(1)}` : 'The update could not be put together. Try again later.')); });
    });
  }

  /** The first page is on screen, so this version works. Says what there is to tell the player, if anything. */
  async confirm() {
    if (!this.supported || !fs.existsSync(this.#file('trial'))) return null;
    await fs.promises.rm(this.#file('trial'), { force: true });
    await fs.promises.rm(this.#file('previous'), { recursive: true, force: true }).catch(() => {});
    return this.current;
  }
  /** Asks bin/passdeck to start PassDeck again once it has closed. */
  restart() { fs.writeFileSync(this.#file('restart'), ''); }
  /** PassDeck closes: an unfinished update starts over next time. */
  close() {
    if (this.stop) this.stop.abort();
    if (this.child) { try { process.kill(-this.child.pid, 'SIGTERM'); } catch { /* already gone */ } }
  }
}

module.exports = { isInstalled, Updater, download, readRelease, newer, plain };
