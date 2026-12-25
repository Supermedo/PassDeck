'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = {
  market: null,             // two letters, chosen on first run
  downloads: true,          // use the Nexus engine at all
  slowDownloads: true,      // cap downloads while streaming
  streamLimitMiB: 1,
  microphone: false,        // let cloud games use the mic
  hardwareVideo: true,
  directPicture: true,      // installed games draw straight to the screen, as Steam's own do
  autoUpdate: true,         // download new versions of PassDeck by itself
  recent: [],               // [{id, at, how}]
  onDevice: [],             // product ids that were installed when last seen
  paused: [],               // downloads the user paused; the others go on at the next start
  heldLimit: null,          // user's own limit, restored after a stream (survives a crash)
  noticeAccepted: false,
  skipped: null,            // the version we said did not start here
};

class Settings {
  constructor(file) {
    this.file = file;
    this.data = { ...DEFAULTS };
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const key of Object.keys(DEFAULTS)) if (key in saved) this.data[key] = saved[key];
    } catch { /* first run */ }
  }
  get(key) { return this.data[key]; }
  set(patch) {
    for (const [key, value] of Object.entries(patch)) if (key in DEFAULTS) this.data[key] = value;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data, null, 1));
    fs.renameSync(`${this.file}.tmp`, this.file);
  }
  played(id, how) {
    const recent = [{ id, at: Date.now(), how }, ...this.data.recent.filter((r) => r.id !== id)].slice(0, 20);
    this.set({ recent });
  }
}
module.exports = { Settings, DEFAULTS };
