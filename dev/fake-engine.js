#!/usr/bin/env node
'use strict';
// Stand-in for the Nexus core: same framing and replies, no account and no network.
// Message shapes were copied from nexus-launcher 0.6.4 (src/core.rs, src/core_play.rs, and for downloads
// src/core_install_job.rs and src/core_install_waiting.rs). Keep the names of the fields exactly as they are there.
const { FrameReader, encodeFrame } = require('../app/lib/engine');

const GB = 1e9;
const signedIn = process.env.FAKE_SIGNED_IN !== '0';
const speed = Number(process.env.FAKE_SPEED || 1);
const state = {
  nativeBackendVersion: '0.2.24', backendBootstrap: null, connectivity: { state: 'online' },
  auth: { stored: signedIn, username: signedIn ? 'player@example.com' : null, ...(process.env.FAKE_PLAYER && { player: process.env.FAKE_PLAYER }), running: false, note: null },
  credentialStore: { browser: { ready: true, selected: 'flatpak:user:org.chromium.Chromium:x86_64:stable' } },
  settings: { firstRunCompleted: false, market: 'neutral', downloadLimitMiB: 0 },
  games: [], downloads: [], gameOperation: null, cloudSaveWarningAcknowledged: false, runtimeImport: null,
  gameLibraries: { locations: [
    { id: 'default', name: 'Built-in library', path: '/home/deck/.local/share/nexus/profile/Games', available: true, availableBytes: 9 * GB, default: true },
    { id: 'sd-1', name: 'SD card', path: '/run/media/deck/SD/Games', available: true, availableBytes: 400 * GB, default: false }] },
};
if (process.env.FAKE_GAMES) state.gameLibraries.locations[0].path = process.env.FAKE_GAMES;
let busy = Number(process.env.FAKE_BUSY || 0);
// Microsoft wants the player to sign in again: the account is there, but nothing about its licences can be learned.
let refused = !!process.env.FAKE_REFUSED;
const licences = () => { if (refused) throw new Refused('LIBRARY_UNAVAILABLE', 'Microsoft account licenses could not be verified.'); };
// Games the engine can download but not start: the row is what src/core_install_state.rs writes for an MSIXVC2 package.
// With FAKE_STARTS it acts as an engine that can start them too.
const staged = new Set((process.env.FAKE_STAGED || '').split(',').filter(Boolean));
const installed = (id, title) => ({ id: `game-${id}`, title, storeId: id, offerProductId: id, path: `${state.gameLibraries.locations[0].path}/game-${id}`, ...(staged.has(id)
  ? { installFormat: 'MSIXVC2', installState: 'staged', ...(process.env.FAKE_STARTS ? { launchAvailable: true, installMessage: null, executable: 'Emu.exe' } : { launchAvailable: false, installMessage: 'Installed. Playing is not supported for this package yet.' }) } : { installState: 'ready' }) });
for (const id of (process.env.FAKE_INSTALLED || '').split(',').filter(Boolean)) state.games.push(installed(id, 'Fake game'));
// What is left of a download after PassDeck was closed: no total, no speed, and it can only be resumed.
for (const id of (process.env.FAKE_UNFINISHED || '').split(',').filter(Boolean)) state.downloads.push({ id: `dl-${id}`, title: 'Fake game', productId: id, baseProductId: id, kind: 'install', gameId: null, status: 'paused', downloadedBytes: 12 * GB, destination: '/games/fake', recovered: true, canResumeRecovered: true, error: null });
let runtime = process.env.FAKE_RUNTIME === '0' ? null : '10-1', seq = 0, timer = null, game = null;
const send = (frame) => process.stdout.write(encodeFrame({ v: 1, ...frame }));
const snapshot = () => send({ kind: 'event', seq: ++seq, target: 'main', name: 'snapshot', data: state });
class Refused extends Error { constructor(code, message, extra) { super(message); Object.assign(this, { code, extra }); } }

function tick() {
  const d = state.downloads.find((x) => x.status === 'running') || state.downloads.find((x) => x.status === 'queued');
  if (!d) return;
  const step = d.status === 'queued' ? 'metadata' : d.phase === 'metadata' ? 'downloading' : d.phase;
  if (step === 'metadata') Object.assign(d, { status: 'running', waiting: false, phase: step, downloadedBytes: d.downloadedBytes || 0, totalBytes: null, progress: null, bytesPerSecond: null, etaBytesPerSecond: null, canPause: false, canCancel: false, controlPending: false });
  if (step === 'downloading') {
    const totalBytes = 40 * GB, downloadedBytes = Math.min(totalBytes, d.downloadedBytes + totalBytes * 0.02 * speed);
    Object.assign(d, { phase: step, totalBytes, downloadedBytes, progress: Math.min(99.9, downloadedBytes / totalBytes * 100), bytesPerSecond: 42e6, etaBytesPerSecond: 40e6, canPause: true, canCancel: true });
    if (downloadedBytes === totalBytes) Object.assign(d, { phase: 'finalizing', bytesPerSecond: null, etaBytesPerSecond: null, canPause: false, canCancel: false });
  } else if (step === 'finalizing') {
    Object.assign(d, { status: 'completed', phase: 'complete' });
    state.games.push(installed(d.productId, d.title));
    send({ kind: 'event', seq: ++seq, target: 'main', name: 'download-completed', data: { title: d.title } });
  }
  snapshot();
}

const download = (id) => state.downloads.find((d) => d.id === id) || (() => { throw new Refused('NOT_FOUND', 'Download not found'); })();
const methods = {
  'get-snapshot': () => state,
  'finish-local-setup': () => { state.settings.firstRunCompleted = true; },
  'account-refresh': () => state.auth,
  // Two pages of real store products: a PC game, a console game that streams, one that is also in Game Pass, a bundle.
  'account-library': ([kind, cursor, refresh, sort]) => {
    if (!state.auth.stored) throw new Refused('NOT_SIGNED_IN', 'Sign in first.');
    if (kind !== 'owned' || typeof refresh !== 'boolean' || sort !== null) throw new Refused('BAD_ARGUMENTS', 'Invalid account Library request.');
    if (busy-- > 0) throw new Refused('LIBRARY_PROFILE_BUSY', 'Another Microsoft Store account operation is running.');
    licences();
    const row = (productId, title, installability, extra) => ({ productId, title, installability, access: 'owned', ...extra });
    return cursor ? { kind, products: [row('9NXFX68ZNKK0', 'Grand Theft Auto V Enhanced (PC)', 'supported'), row('9N2S04LGXXH4', 'Resident Evil Village', 'unknown', { ownedBundleRefs: ['9NXFX68ZNKK0'] })], cursor: null }
      : { kind, products: [row('9P3J32CTXLRZ', 'ELDEN RING', 'unsupported'), row('9NG07QJNK38J', 'Among Us', 'supported'), row('9ZZZZZZZZZZZ', 'Delisted Game', 'supported')], cursor: '1:owned:60' };
  },
  'runtime-families': () => [{ id: 'nexus', installed: runtime, version: runtime }, { id: 'nexus-cachyos', installed: null }],
  'runtime-family-check': () => ({ installSupported: true, available: { candidateSha256: 'a'.repeat(64) } }),
  'runtime-family-install': () => { runtime = '10-1'; return {}; },
  'set-store-market': ([before, next]) => {
    if (before !== state.settings.market) throw new Refused('MARKET_CHANGED', 'The market changed.');
    state.settings.market = next;
  },
  'set-signin-browser': () => ({}),
  'update-settings': ([patch]) => { Object.assign(state.settings, patch); return state.settings; },
  // src/core_logout.rs, Mode::request: the accounts to sign out have to be named, and be the ones signed in.
  logout: (args) => {
    if (args.length !== 2 || !(args[0] || args[1])) throw new Refused('BAD_ARGUMENTS', 'Confirm sign-out for the displayed active accounts.');
    if (args[0] !== (state.auth.username || null) || args[1] !== (state.auth.player || null)) throw new Refused('ACCOUNT_CHANGED', 'The active account changed. Refresh its status before signing out.');
    state.auth = { stored: false, username: null, running: false, note: null };
  },
  'install-plan': ([id]) => licences() || ({ rootProductId: id, market: state.settings.market, availableBytes: 9 * GB, gameLibraries: state.gameLibraries, unavailableReason: null,
    choices: [{ productId: id, contentId: '11111111-2222-3333-4444-555555555555', title: 'Fake game', downloadBytes: 40 * GB, installBytes: 48 * GB }] }),
  'start-install': ([o]) => {
    if (!state.auth.stored) throw new Refused('INSTALL_ACCOUNT_REQUIRED', 'Sign in first.');
    state.downloads.push({ id: `dl-${o.productId}`, title: 'Fake game', productId: o.productId, kind: 'install', gameId: null, status: 'queued', waiting: true, recovered: false, canResumeRecovered: false, canCancel: true, canPause: false, phase: 'Waiting in install queue', destination: null, libraryId: o.libraryId });
  },
  'pause-download': ([id]) => {
    if (!download(id).canPause) throw new Refused('INSTALL_CONTROL_UNAVAILABLE', 'The installation cannot change state now.');
    Object.assign(download(id), { status: 'paused', bytesPerSecond: null, etaBytesPerSecond: null });
  },
  'resume-download': ([id]) => {
    const d = download(id);
    Object.assign(d, d.canResumeRecovered ? { status: 'queued', waiting: true, recovered: false, canResumeRecovered: false, canCancel: true } : { status: 'running' });
  },
  'cancel-download': ([id]) => {
    if (!download(id).canCancel) throw new Refused('INSTALL_CONTROL_UNAVAILABLE', 'Only a waiting installation or an active transfer can be cancelled, keeping its files.');
    Object.assign(download(id), { status: 'cancelled', bytesPerSecond: null, canPause: false, canCancel: false });
  },
  'remove-download': ([id]) => { state.downloads = state.downloads.filter((d) => d !== download(id)); },
  'set-default-game-library': ([id]) => { for (const l of state.gameLibraries.locations) l.default = l.id === id; },
  'game-removal-preview': ([id]) => {
    if (state.games.some((g) => g.id === id && g.installState !== 'ready')) throw new Refused('GAME_REMOVE_UNAVAILABLE', 'Finish the interrupted installation update before reviewing this folder');
    return { kind: 'managed', path: '/games/fake', deleteReview: '1:2:3' };
  },
  'update-game': ([id, patch]) => {
    const g = state.games.find((x) => x.id === id);
    const tools = patch.launchTools, fine = Object.keys(patch).join() === (tools ? 'launchTools' : 'cloudSavesDisabled') && (tools ? typeof tools.launchOptions === 'string' : typeof patch.cloudSavesDisabled === 'boolean');
    if (!g || !fine) throw new Refused('BAD_ARGUMENTS', 'This game preference is not supported');
    Object.assign(g, patch);
  },
  'remove-game': ([id, how]) => {
    if (how !== 'library' || !state.games.some((g) => g.id === id)) throw new Refused('GAME_REMOVE_UNAVAILABLE', 'Game not found in this library');
    state.games = state.games.filter((g) => g.id !== id);
    return { id, keptFiles: true };
  },
  'delete-game-files': ([id]) => { state.games = state.games.filter((g) => g.id !== id); },
  'acknowledge-cloud-warning': ([id, text]) => {
    if (id !== state.gameOperation.id || text !== state.gameOperation.cloudSaveWarning) throw new Refused('BAD_ARGUMENTS', 'Invalid warning acknowledgement.');
    state.cloudSaveWarningAcknowledged = true;
  },
  'cancel-game': ([token]) => {
    const op = state.gameOperation;
    if (!op || op.status !== 'running') throw new Refused('GAME_STOP_FAILED', 'No game is running');
    if (token !== undefined && token !== op.requestId) throw new Refused('GAME_STOP_FAILED', 'The captured game operation changed. This Stop was not applied.');
    end('complete');
  },
};

function end(status) {
  clearTimeout(game);
  Object.assign(state.gameOperation, { status, phase: 'Cloud saves need attention.', cloudSaveWarning: process.env.FAKE_SAVED ? null : 'The last save was not uploaded.' });
  state.cloudSaveWarningAcknowledged = false;
  snapshot();
}

// src/core_login.rs, Intent: an account that is saved can only be signed in again, and that has to be said.
// The answer comes when the sign-in has ended, and until then the account stays as it was.
function login(id, args) {
  const fail = (code, message) => { send({ kind: 'response', id, ok: false, error: { code, message } }); return snapshot(); };
  if (args.length > 1 || (args.length && Object.keys(args[0]).join() !== 'reauthenticate')) return fail('BAD_ARGUMENTS', 'Invalid sign-in intent.');
  if (state.auth.stored !== !!(args[0] && args[0].reauthenticate)) return fail('ACCOUNT_CHANGED', 'The account changed before sign-in. No credentials were replaced.');
  state.auth = { ...state.auth, running: true };
  snapshot();
  return setTimeout(() => {
    state.auth = { ...state.auth, stored: true, username: 'player@example.com', running: false, note: null };
    refused = false;
    send({ kind: 'response', id, ok: true, result: {} });
    snapshot();
  }, Number(process.env.FAKE_LOGIN_MS || 0));
}

function launch(id, [gameId, steam, consent]) {
  const fail = (code, message) => send({ kind: 'response', id, ok: false, error: { code, message, retryable: false } });
  if (state.games.some((g) => g.id === gameId && g.installState === 'staged' && !g.launchAvailable)) return fail('BAD_ARGUMENTS', 'This MSIXVC2 installation cannot be launched yet');
  if (state.gameOperation && state.gameOperation.cloudSaveWarning && !state.cloudSaveWarningAcknowledged) return fail('BAD_ARGUMENTS', 'Review the cloud-save warning before starting another game.');
  if (steam && (Object.keys(steam).sort().join() !== 'environment,overlayFiltered' || !steam.environment.SteamGameId)) return fail('BAD_ARGUMENTS', 'Invalid Steam controller launch context');
  state.gameOperation = { requestId: id, gameId, kind: 'launch', status: 'preparing' };
  snapshot();
  return setTimeout(() => {
    if (process.env.FAKE_BATTLEYE && consent !== 'install-battleye-lutris') { state.gameOperation = null; fail('BATTLEYE_INSTALL_CONFIRMATION', 'Confirm the download.'); return snapshot(); }
    state.gameOperation = { id: `op-${id}`, requestId: id, gameId, kind: 'launch', status: 'running', phase: 'Game session is active.', cloudSaveWarning: null };
    send({ kind: 'response', id, ok: true, result: { started: true } });
    game = setTimeout(() => end('complete'), Number(process.env.FAKE_PLAY_MS || 2500));
    return snapshot();
  }, 400);
}

const reader = new FrameReader(({ id, method, args }) => {
  if (method === 'launch-game') return launch(id, args);
  if (method === 'login') return login(id, args);
  if (method === 'shutdown') {
    const active = state.downloads.find((d) => d.status === 'running');
    if (active && args[0] !== active.id) return send({ kind: 'response', id, ok: false, error: { code: 'ACTIVE_DOWNLOAD_CONFIRMATION', message: 'A download is active.', downloadId: active.id } });
    send({ kind: 'response', id, ok: true, result: {} });
    clearInterval(timer); clearTimeout(game);
    return process.stdin.pause();
  }
  try {
    if (!methods[method]) throw new Refused('NOT_IMPLEMENTED', `Not implemented: ${method}`);
    const result = methods[method](args);
    send({ kind: 'response', id, ok: true, result: result === undefined ? {} : result });
  } catch (error) { send({ kind: 'response', id, ok: false, error: { code: error.code || 'FAKE', message: error.message } }); }
  return snapshot();
});
process.stdin.on('data', (chunk) => reader.push(chunk));
send({ kind: 'ready', protocol: 'nexus-native-1', implementedMethods: [...Object.keys(methods), 'login', 'launch-game', 'shutdown'], events: ['snapshot', 'download-completed'] });
timer = setInterval(tick, 250);
