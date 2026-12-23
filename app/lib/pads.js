'use strict';
// Notices View + Menu being held while an installed game is on screen. PassDeck's window is hidden
// then, and a hidden page gets no controller input, so this reads Linux's joystick files instead.
// It only looks at those two buttons, and only while a game runs.
const fs = require('node:fs');
const path = require('node:path');

const HOLD_MS = 1000, POLL_MS = 60, SCAN_MS = 3000;
const FIRST = 0x120, SELECT = 0x13a, START = 0x13b; // BTN_JOYSTICK, BTN_SELECT (View), BTN_START (Menu)

/** The joystick driver numbers the buttons a controller has, in order. [View, Menu], or null if one is missing. */
function buttonNumbers(capabilities) {
  const words = capabilities.trim().split(/\s+/).reverse().map((word) => BigInt(`0x${word}`));
  const has = (code) => Number(((words[code >> 6] || 0n) >> BigInt(code & 63)) & 1n);
  if (!has(SELECT) || !has(START)) return null;
  const number = (code) => { let n = 0; for (let c = FIRST; c < code; c++) n += has(c); return n; };
  return [number(SELECT), number(START)];
}

class PadWatch {
  constructor({ onHold, input = '/dev/input', sys = '/sys/class/input' }) {
    Object.assign(this, { onHold, input, sys, pads: new Map(), timer: null });
  }

  start() {
    if (this.timer) return;
    this.scanAt = 0;
    this.timer = setInterval(() => this.#tick(Date.now()), POLL_MS);
  }
  stop() {
    clearInterval(this.timer);
    this.timer = null;
    for (const name of [...this.pads.keys()]) this.#drop(name);
  }

  #drop(name) { try { fs.closeSync(this.pads.get(name).file); } catch { /* gone already */ } this.pads.delete(name); }

  /** Controllers can come and go while the game runs. */
  #scan() {
    let names = [];
    try { names = fs.readdirSync(this.input).filter((n) => /^js\d+$/.test(n)); } catch { return; }
    for (const name of names) {
      if (this.pads.has(name)) continue;
      try {
        const numbers = buttonNumbers(fs.readFileSync(path.join(this.sys, name, 'device/capabilities/key'), 'utf8'));
        if (!numbers) continue;
        const file = fs.openSync(path.join(this.input, name), fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
        this.pads.set(name, { file, numbers, down: [false, false], since: 0 });
      } catch { /* not readable, or just unplugged */ }
    }
  }

  #tick(now) {
    if (now >= this.scanAt) { this.scanAt = now + SCAN_MS; this.#scan(); }
    const events = Buffer.alloc(8 * 64); // struct js_event: time (4), value (2), type (1), number (1)
    for (const [name, pad] of this.pads) {
      try {
        for (let size; (size = fs.readSync(pad.file, events, 0, events.length, null)) > 0;) {
          for (let at = 0; at + 8 <= size; at += 8) {
            const which = (events[at + 6] & 0x7f) === 1 ? pad.numbers.indexOf(events[at + 7]) : -1;
            if (which >= 0) pad.down[which] = events.readInt16LE(at + 4) !== 0;
          }
        }
      } catch (error) { if (error.code !== 'EAGAIN') { this.#drop(name); continue; } }
      if (!pad.down[0] || !pad.down[1]) pad.since = 0;
      else if (!pad.since) pad.since = now;
      else if (pad.since > 0 && now - pad.since >= HOLD_MS) { pad.since = -1; this.onHold(); } // once per hold
    }
  }
}

module.exports = { PadWatch, buttonNumbers };
