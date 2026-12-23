'use strict';
// Client for the Nexus Launcher core ("nexus-native-1"). The core is started as
// `Nexus.AppImage --rust-core <profile>` and speaks length-prefixed JSON frames
// over stdio. It owns sign-in, licences, downloads, runtimes and game sessions;
// this file only transports requests and mirrors its state.
const { EventEmitter } = require('node:events');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PROTOCOL = 'nexus-native-1';
const FRAME_LIMIT = 16 * 1024 * 1024;
const MAX_INFLIGHT = 6; // the core allows 8; leave room for shutdown and Stop

class EngineError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'EngineError';
    this.code = code;
    this.retryable = !!extra.retryable;
    this.downloadId = extra.downloadId;
  }
}

function encodeFrame(value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32BE(body.length);
  return Buffer.concat([head, body]);
}

class FrameReader {
  constructor(onFrame) { this.onFrame = onFrame; this.chunks = []; this.size = 0; this.need = -1; }
  push(chunk) {
    this.chunks.push(chunk);
    this.size += chunk.length;
    for (;;) {
      if (this.need < 0) {
        if (this.size < 4) return;
        const buf = this.#join();
        this.need = buf.readUInt32BE(0);
        if (this.need === 0 || this.need > FRAME_LIMIT) throw new EngineError('BAD_FRAME', `Bad frame length ${this.need}`);
        this.chunks = [buf.subarray(4)];
        this.size -= 4;
      }
      if (this.size < this.need) return;
      const buf = this.#join();
      const body = buf.subarray(0, this.need);
      this.chunks = [buf.subarray(this.need)];
      this.size -= this.need;
      this.need = -1;
      this.onFrame(JSON.parse(body.toString('utf8')));
    }
  }
  #join() { return this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks); }
}

/** The one profile the AppImage accepts for this user (it rejects any other). */
function profilePath(env) {
  let data = env.XDG_DATA_HOME && path.posix.isAbsolute(env.XDG_DATA_HOME)
    ? env.XDG_DATA_HOME : path.posix.join(env.HOME || '/', '.local/share');
  try { data = fs.realpathSync(data); } catch { /* first run: created by the core */ }
  const root = path.posix.join(data, 'nexus');
  const current = path.posix.join(root, 'profile');
  const first = path.posix.join(root, 'rust-profiles/default/service');
  return !fs.existsSync(current) && fs.existsSync(first) ? first : current;
}

// Steam identity and controller context. Gaming Mode uses it to tell which window
// belongs to the running Steam entry, so games must inherit ours.
const STEAM_ENV = [
  'SteamAppId', 'SteamGameId', 'SteamOverlayGameId', 'STEAM_COMPAT_APP_ID',
  'SDL_GAMECONTROLLERCONFIG', 'SDL_GAMECONTROLLER_IGNORE_DEVICES',
  'SDL_GAMECONTROLLER_IGNORE_DEVICES_EXCEPT', 'SDL_GAMECONTROLLER_ALLOW_STEAM_VIRTUAL_GAMEPAD',
  'SteamVirtualGamepadInfo', 'SteamVirtualGamepadInfo_Proton',
];
const PASS_ENV = [
  'HOME', 'XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
  'DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'LANG', 'LC_ALL', 'LC_MESSAGES',
  ...STEAM_ENV, 'NEXUS_STEAM_OVERLAY_FILTERED',
];

/** The Steam context argument of `launch-game`, or null when not started by Steam. */
function steamContext(env) {
  if (!/^[1-9]\d{0,19}$/.test(env.SteamGameId || '')) return null;
  const environment = {};
  for (const key of STEAM_ENV) {
    const value = env[key];
    if (value === undefined || value.length > 32768) continue;
    if (['SteamAppId', 'SteamOverlayGameId', 'STEAM_COMPAT_APP_ID'].includes(key) && !/^\d{1,20}$/.test(value)) continue;
    if (key !== 'SDL_GAMECONTROLLERCONFIG' && /[\r\n]/.test(value)) continue;
    environment[key] = value;
  }
  return { environment, overlayFiltered: env.NEXUS_STEAM_OVERLAY_FILTERED === '1' };
}

function coreEnv(env, market) {
  const out = { PATH: '/usr/bin:/bin' };
  for (const key of PASS_ENV) if (env[key]) out[key] = env[key];
  if (market) out.NEXUS_CORE_LOCALE_MARKET = market;
  return out;
}

class Engine extends EventEmitter {
  /** @param {{command:string[], env:object, profile:string, spawnFn?:Function, readyMs?:number}} options */
  constructor(options) {
    super();
    this.options = { spawnFn: spawn, readyMs: 25000, ...options };
    this.status = 'stopped';
    this.snapshot = null;
    this.methods = new Set();
    this.error = null;
    this.nextId = 1;
    this.pending = new Map();
    this.queue = [];
    this.stopping = false;
    this.stderr = '';
  }

  async start() {
    if (this.child) return;
    this.stopping = false;
    this.#setStatus('starting');
    const [bin, ...prefix] = this.options.command;
    try {
      await this.#launch(bin, prefix);
    } catch (first) {
      // No FUSE available: the AppImage runtime can unpack itself instead.
      if (prefix.includes('--appimage-extract-and-run') || this.stopping) return this.#fail(first);
      try { await this.#launch(bin, ['--appimage-extract-and-run', ...prefix]); }
      catch (second) { return this.#fail(second); }
    }
    this.#setStatus('ready');
    this.#applySnapshot(await this.request('get-snapshot'));
  }

  #fail(error) {
    this.error = error.message;
    this.#setStatus('failed');
    throw error;
  }

  #launch(bin, prefix) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const child = this.options.spawnFn(bin, [...prefix, '--rust-core', this.options.profile],
        { env: this.options.env, stdio: ['pipe', 'pipe', 'pipe'] });
      const done = (fn, value) => { if (!settled) { settled = true; clearTimeout(timer); fn(value); } };
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        done(reject, new EngineError('ENGINE_TIMEOUT', 'The download engine did not start in time.'));
      }, this.options.readyMs);
      const reader = new FrameReader((frame) => {
        if (!settled) {
          if (frame.kind !== 'ready' || frame.protocol !== PROTOCOL) {
            child.kill('SIGKILL');
            return done(reject, new EngineError('ENGINE_PROTOCOL', 'This version of the download engine is not supported.'));
          }
          this.child = child;
          this.methods = new Set(frame.implementedMethods);
          return done(resolve);
        }
        this.#onFrame(frame);
      });
      child.stdout.on('data', (chunk) => {
        try { reader.push(chunk); } catch (error) {
          child.kill('SIGKILL');
          done(reject, error);
        }
      });
      child.stderr.on('data', (chunk) => { this.stderr = (this.stderr + chunk).slice(-16384); });
      child.stdin.on('error', () => {});
      child.on('error', (error) => done(reject, new EngineError('ENGINE_MISSING', error.message)));
      child.on('exit', (code) => {
        done(reject, new EngineError('ENGINE_EXITED', `The download engine stopped while starting (code ${code}).`));
        if (this.child === child) this.#onExit(code);
      });
    });
  }

  #onExit(code) {
    this.child = null;
    const error = new EngineError('ENGINE_EXITED', 'The download engine stopped.', { retryable: true });
    for (const entry of this.pending.values()) entry.reject(error);
    for (const entry of this.queue.splice(0)) entry.reject(error);
    this.pending.clear();
    if (!this.stopping) this.error = `The download engine stopped (code ${code}).`;
    this.#setStatus(this.stopping ? 'stopped' : 'failed');
  }

  #onFrame(frame) {
    if (frame.kind === 'response') {
      const entry = this.pending.get(frame.id);
      if (!entry) return;
      this.pending.delete(frame.id);
      if (frame.ok) entry.resolve(frame.result);
      else {
        const e = frame.error || {};
        entry.reject(new EngineError(e.code || 'ENGINE_ERROR', e.message || 'The download engine refused this request.', e));
      }
      this.#drain();
    } else if (frame.kind === 'event') {
      if (frame.name === 'snapshot') this.#applySnapshot(frame.data);
      else this.emit(frame.name, frame.data);
    } else if (frame.kind === 'platform-request') {
      this.#write({ v: 1, kind: 'platform-response', id: frame.id, ok: false,
        error: { code: 'UNSUPPORTED', message: 'Not available in Gaming Mode.', retryable: false } });
    }
  }

  #applySnapshot(data) {
    if (!data || typeof data !== 'object') return;
    this.snapshot = data;
    this.emit('snapshot', data);
  }

  #setStatus(status) {
    if (status === 'ready' || status === 'starting') this.error = null;
    this.status = status;
    this.emit('status', status);
  }

  #write(frame) { if (this.child) this.child.stdin.write(encodeFrame(frame)); }

  request(method, ...args) {
    return new Promise((resolve, reject) => {
      if (!this.child) return reject(new EngineError('ENGINE_OFFLINE', 'The download engine is not running.', { retryable: true }));
      this.queue.push({ method, args, resolve, reject });
      this.#drain();
    });
  }

  #drain() {
    while (this.queue.length && this.pending.size < MAX_INFLIGHT) this.#send(this.queue.shift());
  }

  #send({ method, args, resolve, reject }) {
    const id = String(this.nextId++);
    this.pending.set(id, { resolve, reject });
    this.#write({ v: 1, kind: 'request', id, window: 'main', method, args });
  }

  /** Clean shutdown. An active download is checkpointed by the core and resumes later. */
  async stop(graceMs = 20000) {
    const child = this.child;
    if (!child) return;
    this.stopping = true;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    const ask = (args) => new Promise((resolve, reject) => this.#send({ method: 'shutdown', args, resolve, reject }));
    const polite = ask([]).catch((error) => {
      if (error.code === 'ACTIVE_DOWNLOAD_CONFIRMATION' && error.downloadId) return ask([error.downloadId]);
    }).catch(() => {});
    polite.then(() => child.stdin.end());
    const timer = setTimeout(() => child.kill('SIGKILL'), graceMs);
    await exited;
    clearTimeout(timer);
  }
}

module.exports = { Engine, EngineError, FrameReader, encodeFrame, profilePath, coreEnv, steamContext, PROTOCOL };
