'use strict';
// Reads controllers from Linux's joystick files, for the two cases that Chromium leaves out.
// PadWatch notices View + Menu being held while an installed game is on screen. PassDeck's window is
// hidden then, and a hidden page gets no controller input. It only looks at those two buttons.
// PadReader steps in while PassDeck is on screen and there are several virtual controllers.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');

const HOLD_MS = 1000, POLL_MS = 60, SCAN_MS = 3000;
const FIRST = 0x120, SELECT = 0x13a, START = 0x13b; // BTN_JOYSTICK, BTN_SELECT (View), BTN_START (Menu)

/** The joystick driver numbers the buttons (or axes) a controller has, in order: code -> number, or -1. */
function numbering(capabilities, first) {
  const words = capabilities.trim().split(/\s+/).reverse().map((word) => BigInt(`0x${word}`));
  const has = (code) => Number(((words[code >> 6] || 0n) >> BigInt(code & 63)) & 1n);
  return (code) => { if (!has(code)) return -1; let n = 0; for (let c = first; c < code; c++) n += has(c); return n; };
}
/** [View, Menu], or null if one is missing. */
function buttonNumbers(capabilities) {
  const both = [SELECT, START].map(numbering(capabilities, FIRST));
  return both.includes(-1) ? null : both;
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

// Linux's codes, in the order of the web's standard controller: A B X Y LB RB LT RT View Menu, both
// sticks pressed in, up down left right, and the Xbox button. LT, RT and the D-pad are axes on Linux.
const BUTTONS = [[0, 0x130], [1, 0x131], [2, 0x133], [3, 0x134], [4, 0x136], [5, 0x137], [8, SELECT], [9, START], [10, 0x13d], [11, 0x13e], [16, 0x13c]];
const TRIGGERS = [[6, 2], [7, 5]];
const DPAD = [[12, 17, -1], [13, 17, 1], [14, 16, -1], [15, 16, 1]];
const STICKS = [0, 1, 3, 4];

/**
 * Chromium tells controllers apart by their place in /sys. All virtual ones share one place, so of
 * several it hears only the last. Steam makes a virtual controller for each one it knows, and some
 * handhelds always have two. This reads them all then, and reports the one in use as the only one:
 * {ids, buttons: [17 values], axes: [4]}, or null once Chromium can do it alone.
 */
class PadReader {
  constructor({ onState, input = '/dev/input', sys = '/sys/class/input', virtual = '/sys/devices/virtual/input/' }) {
    Object.assign(this, { onState, input, sys, virtual, pads: new Map(), active: null, on: false, timer: null });
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.#scan(), 1000);
    this.#scan();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = null;
    for (const pad of this.pads.values()) pad.reader.kill();
    this.pads.clear();
    this.#off();
  }
  #off() { this.active = null; if (this.on) { this.on = false; this.onState(null); } }

  #scan() {
    const isVirtual = (name) => { try { return fs.realpathSync(path.join(this.sys, name)).startsWith(this.virtual); } catch { return false; } };
    let names = [];
    try { names = fs.readdirSync(this.sys).filter((name) => /^js\d+$/.test(name) && isVirtual(name)); } catch { /* none at all */ }
    if (!names.length) { this.#off(); return; }
    // When one of several goes, Chromium does not look for the others. So go on until all are gone.
    if (!this.on && names.length === 1) return;
    this.on = true;
    for (const name of names) if (!this.pads.has(name)) this.#open(name);
  }

  #open(name) {
    const file = path.join(this.input, name);
    const info = (what) => fs.readFileSync(path.join(this.sys, name, 'device', what), 'utf8').trim();
    const table = (codes, number) => Object.fromEntries(codes.map((code) => [code, number(code)]));
    let id, button, axis;
    try {
      const keys = info('capabilities/key');
      if (!buttonNumbers(keys)) return;
      button = table(BUTTONS.map((b) => b[1]), numbering(keys, FIRST));
      axis = table([...STICKS, ...TRIGGERS.map((t) => t[1]), ...DPAD.map((d) => d[1])], numbering(info('capabilities/abs'), 0));
      id = `${info('id/vendor')}:${info('id/product')}`;
      fs.accessSync(file, fs.constants.R_OK); // a new one may take a moment to become readable
    } catch { return; }
    // A small program waits for the controller, so a press arrives at once and nothing has to poll.
    const reader = spawn('dd', [`if=${file}`, 'bs=512', 'status=none'], { stdio: ['ignore', 'pipe', 'ignore'] });
    const pad = { id, button, axis, reader, down: {}, at: {}, rest: Buffer.alloc(0) };
    this.pads.set(name, pad);
    reader.on('error', () => {});
    reader.stdout.on('data', (data) => { if (this.pads.get(name) === pad) this.#events(pad, data); });
    reader.on('close', () => { // unplugged, or about to be made anew by Steam
      if (this.pads.get(name) !== pad) return;
      if (this.active === pad) { pad.down = {}; pad.at = {}; this.onState(this.#state(pad)); this.active = null; }
      this.pads.delete(name);
      setTimeout(() => { if (this.timer) this.#scan(); }, 150);
    });
  }

  #events(pad, data) {
    const bytes = Buffer.concat([pad.rest, data]);
    let at = 0;
    for (; at + 8 <= bytes.length; at += 8) { // struct js_event, as above
      const into = (bytes[at + 6] & 0x7f) === 1 ? pad.down : pad.at;
      into[bytes[at + 7]] = bytes.readInt16LE(at + 4);
    }
    pad.rest = bytes.subarray(at);
    const state = this.#state(pad);
    if (state.buttons.some((v) => v > 0.5) || state.axes.some((v) => Math.abs(v) > 0.5)) this.active = pad;
    if (this.active === pad) this.onState(state);
  }

  #state(pad) {
    const axis = (code, idle = 0) => Math.max(-1, (pad.at[pad.axis[code]] ?? idle * 32767) / 32767);
    const buttons = Array(17).fill(0);
    for (const [i, code] of BUTTONS) buttons[i] = pad.down[pad.button[code]] ? 1 : 0;
    for (const [i, code] of TRIGGERS) buttons[i] = (axis(code, -1) + 1) / 2;
    for (const [i, code, way] of DPAD) buttons[i] = axis(code) * way > 0.5 ? 1 : 0;
    return { ids: [...new Set([...this.pads.values()].map((p) => p.id))], buttons, axes: STICKS.map((code) => axis(code)) };
  }
}

module.exports = { PadWatch, PadReader, buttonNumbers };
