'use strict';
// The engine that can also start original Xbox games (see engine-original/). Only players who turn it on get it. It
// lies beside the usual one, and PassDeck uses it for everything while it is there.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { download } = require('./update');

const RELEASE = {
  version: '0.6.4-1',
  url: 'https://github.com/Supermedo/PassDeck/releases/download/engine-0.6.4-1/passdeck-engine-0.6.4-1.tar.gz',
  size: 31263826,
  sha256: '9f90cb19ac4f960e45fcdf90f16497e4d19c87710b7f7dc400ce564969a26c99',
};
const PROGRAMS = ['usr/bin/nexus', 'usr/bin/xodus-cli-stage']; // the first one starts the second

class Originals {
  constructor({ dataDir, supported, onChange = () => {}, fetchFn = fetch, release = RELEASE }) {
    Object.assign(this, { supported, onChange, fetch: fetchFn, release });
    this.folder = path.join(dataDir, 'engine-original');
    this.next = `${this.folder}.next`; // complete, waits for a moment when no engine runs
    this.busy = false; this.percent = null; this.stop = null; this.child = null;
  }
  #whole(folder) { return PROGRAMS.every((p) => fs.existsSync(path.join(folder, p))); }
  /** The program to start, or null when the player has not turned this on. */
  get image() { return this.#whole(this.folder) ? path.join(this.folder, PROGRAMS[0]) : null; }
  /** This PassDeck knows another version than the one that is here. */
  get outdated() {
    if (!this.image) return false;
    try { return fs.readFileSync(path.join(this.folder, 'version'), 'utf8').trim() !== this.release.version; } catch { return true; }
  }
  view() { return { available: this.supported, on: !!this.image, busy: this.busy, percent: this.percent, size: this.release.size }; }

  /** Downloads it and unpacks it beside the one in use. settle() then puts it in place. */
  async get() {
    if (!this.supported) throw new Error('This copy of PassDeck was not set up by its installer, so it cannot add this.');
    if (this.busy) return;
    const work = `${this.folder}.new`, file = path.join(work, 'engine.tar.gz'), show = (percent) => { if (percent !== this.percent) { this.percent = percent; this.onChange(); } };
    this.busy = true;
    try {
      show(0);
      await fs.promises.rm(work, { recursive: true, force: true });
      await fs.promises.mkdir(work, { recursive: true, mode: 0o700 });
      this.stop = new AbortController();
      await download({ fetch: this.fetch, url: this.release.url, file, size: this.release.size, sha256: this.release.sha256, stop: this.stop, onPercent: show });
      await this.#unpack(file, work);
      await fs.promises.rm(file);
      if (!this.#whole(work)) throw new Error('The download does not hold what it should, so it was not used.');
      await fs.promises.rm(this.next, { recursive: true, force: true });
      await fs.promises.rename(work, this.next);
    } catch (error) {
      const offline = error instanceof TypeError || ['TimeoutError', 'AbortError'].includes(error.name);
      throw offline ? new Error('GitHub could not be reached. Check the connection and try again.') : error;
    } finally {
      this.busy = false; this.percent = null; this.stop = null;
      await fs.promises.rm(work, { recursive: true, force: true }).catch(() => {});
      this.onChange();
    }
  }
  #unpack(file, folder) {
    return new Promise((resolve, reject) => {
      const child = this.child = spawn('tar', ['-xzf', file, '-C', folder, '--no-same-owner'], { stdio: 'ignore' });
      child.on('error', reject);
      child.on('close', (code) => { this.child = null; if (code === 0) resolve(); else reject(new Error('The download could not be unpacked. Is there enough free space?')); });
    });
  }

  /** Puts a finished download in place. Only while no engine runs. */
  settle() {
    if (!this.#whole(this.next)) return false;
    fs.rmSync(this.folder, { recursive: true, force: true });
    fs.renameSync(this.next, this.folder);
    return true;
  }
  /** Back to the usual engine. Only while no engine runs. */
  remove() { for (const folder of [this.folder, this.next]) fs.rmSync(folder, { recursive: true, force: true }); }
  close() { if (this.stop) this.stop.abort(); if (this.child) this.child.kill(); }
}

module.exports = { Originals, RELEASE };
