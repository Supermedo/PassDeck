'use strict';
const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { Engine, profilePath, coreEnv, steamContext } = require('./lib/engine');
const { Catalog, PRODUCT } = require('./lib/catalog');
const { Store, LOCALES } = require('./lib/store');
const { Owned } = require('./lib/owned');
const account = require('./lib/account');
const { SteamLibrary, playArgument } = require('./lib/steam');
const { Settings } = require('./lib/settings');
const { Cloud } = require('./lib/cloud');
const { isStaged, stagedFolder, removeStaged, keepSavesHere, sweepViews } = require('./lib/staged');
const { directWay, setWay } = require('./lib/picture');
const { PadWatch, PadReader } = require('./lib/pads');
const { pickLibrary, startable, GENRES } = require('./lib/route');
const { Updater, isInstalled } = require('./lib/update');
const { Originals } = require('./lib/originals');
const system = require('./lib/system');

const LANGUAGE = 'en-US';
const RUNTIME_POLICY = { allowCachyos: false, allowPrerelease: false };
const home = app.getPath('home');
const dataDir = process.env.PASSDECK_DATA || path.join(process.env.XDG_DATA_HOME || path.join(home, '.local/share'), 'passdeck');

fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
app.setPath('userData', path.join(dataDir, 'browser'));
const settings = new Settings(path.join(dataDir, 'settings.json'));

// Gaming Mode gives apps an X11 display; do not let Chromium look for Wayland.
if (process.platform === 'linux') app.commandLine.appendSwitch('ozone-platform', 'x11');
if (process.platform === 'linux' && settings.get('hardwareVideo')) {
  app.commandLine.appendSwitch('enable-features', 'AcceleratedVideoDecodeLinuxGL,VaapiIgnoreDriverChecks');
  app.commandLine.appendSwitch('ignore-gpu-blocklist');
}
app.commandLine.appendSwitch('disable-features', 'HardwareMediaKeyHandling');

const catalog = new Catalog({ file: path.join(dataDir, 'catalog.json') });
const store = new Store({ catalog });
const owned = new Owned({ file: path.join(dataDir, 'owned.json'), catalog });
const steam = new SteamLibrary({ dataDir });
const installed = process.platform === 'linux' && isInstalled(__dirname, dataDir);
const updater = new Updater({
  dataDir, current: app.getVersion(), supported: installed,
  automatic: () => settings.get('autoUpdate'),
  allowed: () => !streaming && !playing && !direct && !quitting, // games come first
  onChange: () => push(),
});
const originals = new Originals({ dataDir, supported: installed && !process.env.PASSDECK_ENGINE, onChange: () => push() });
let engineImage = '';          // the program of the engine in use
const wanted = steam.saved(playArgument(process.argv) || ''); // the game whose Steam entry started us
let direct = wanted;           // while set, leaving that game closes PassDeck, like any game in Steam
let window = null, cloud = null, engine = null, quitting = false;
let runtimes = null;           // last runtime-families reply
let browsers = [];             // installed Flatpak browsers the engine can use
let drives = [];
let busy = {};                 // long jobs the UI shows: {browser:'…', runtime:'…'}
let refused = null;            // the game last turned away because another one was running
let streaming = false;         // a cloud game is on screen
let leaving = false;           // close once the save warning has been read
let playing = null;            // {before}: a game started from here; `before` is the previous operation's id
let over = false;              // PassDeck was called up over a running installed game

// ---------------------------------------------------------------- state sent to the interface

const ACTIVE = ['preparing', 'running', 'stopping', 'finalizing'];
let signInAgain = false;
/** Runs a request that needs the licences of the account, and remembers whether Microsoft confirmed them. */
async function withLicences(run) {
  try {
    const result = await run();
    signInAgain = false;
    return result;
  } catch (error) {
    if (account.unconfirmed(error)) signInAgain = true;
    throw error;
  } finally { push(); }
}
const maskAccount = (name) => String(name || '').replace(/^(.)[^@]*(@.*)?$/, (_m, a, d) => `${a}•••${d || ''}`);

function view() {
  const snap = (engine && engine.snapshot) || {};
  const auth = snap.auth || {};
  const op = snap.gameOperation || null;
  const chosen = (snap.credentialStore && snap.credentialStore.browser) || {};
  const nexus = (runtimes || []).find((r) => r.id === 'nexus') || {};
  const importing = snap.runtimeImport && snap.runtimeImport.running ? snap.runtimeImport.phase || 'Installing' : null;
  return {
    settings: { ...settings.data, heldLimit: undefined },
    online: !(snap.connectivity && snap.connectivity.state === 'offline') && require('electron').net.isOnline(),
    streaming: !!(cloud && cloud.active), // or shopping: another page covers ours
    over,
    downloadsEnabled: settings.get('downloads'),
    engine: {
      status: !settings.get('downloads') ? 'off' : engine ? engine.status : 'stopped',
      error: engine && engine.error,
      originals: engineImage.includes('engine-original'), // it can start original Xbox games
      backend: snap.nativeBackendVersion ? 'ready' : snap.backendBootstrap || null,
      signedIn: auth.stored === true, signingIn: auth.running === true, note: auth.running ? auth.note : null,
      account: auth.stored ? maskAccount(auth.username) : null,
      again: signInAgain && auth.stored === true, // Microsoft did not confirm the licences of this account
      browser: browsers.find((b) => b.key === chosen.selected) || null, browserReady: chosen.ready === true, browsers,
      runtime: nexus.installed || null, runtimeBusy: importing || busy.runtime || null, browserBusy: busy.browser || null,
    },
    games: snap.games || [],
    downloads: snap.downloads || [],
    libraries: ((snap.gameLibraries && snap.gameLibraries.locations) || []).map((l) => ({ ...l, isDefault: !!l.default })),
    drives,
    update: updater.view(),
    originals: originals.view(),
    start: direct, // the game whose Steam entry started us, while it is the only thing on screen
    closing: quitting,
    steam: { available: steam.available, games: steam.games },
    session: op && op.kind === 'launch' ? { gameId: op.gameId, status: op.status, phase: op.phase || null } : null,
    // The engine starts no other game until this has been read.
    saveWarning: op && !ACTIVE.includes(op.status) && op.cloudSaveWarning && snap.cloudSaveWarningAcknowledged !== true
      ? { id: op.id, text: op.cloudSaveWarning } : null,
  };
}

let pushTimer = null;
function push() {
  if (pushTimer) return;
  pushTimer = setTimeout(() => {
    pushTimer = null;
    if (window && !window.isDestroyed()) window.webContents.send('state', view());
  }, 80);
}
const notice = (text, tone = 'info') => window && !window.isDestroyed() && window.webContents.send('notice', { text, tone });

// ---------------------------------------------------------------- download engine

async function startEngine() {
  if (!settings.get('downloads') || (engine && engine.child)) return;
  originals.settle();
  engineImage = process.env.PASSDECK_ENGINE || originals.image || path.join(dataDir, 'engine/Nexus-x86_64.AppImage');
  if (!fs.existsSync(engineImage)) {
    engine = { status: 'missing', error: 'The download engine is not installed. Run the PassDeck installer again.', snapshot: null };
    return push();
  }
  engine = new Engine({ command: [engineImage], profile: profilePath(process.env), env: coreEnv(process.env, settings.get('market')) });
  const mine = engine;
  let wasBackend = null;
  engine.on('status', (status) => { if (status === 'failed' && playing) { gameOver(); showHub(); } push(); });
  engine.on('snapshot', (snap) => {
    if (snap.nativeBackendVersion && wasBackend !== snap.nativeBackendVersion) { wasBackend = snap.nativeBackendVersion; afterBackend(mine).catch(() => {}); }
    rememberInstalled(snap.games);
    followSession(snap.gameOperation);
    followSignIn(!!(snap.auth && snap.auth.running));
    push();
  });
  engine.on('download-completed', (d) => {
    const title = (d && d.title) || 'Your game', stuck = ((mine.snapshot && mine.snapshot.games) || []).some((g) => isStaged(g) && !startable(g) && d && g.id === d.id);
    notice(stuck ? `${title} was downloaded, but it cannot start on this device yet.` : `${title} is ready to play.`, stuck ? 'bad' : 'good');
  });
  try {
    await engine.start();
    await prepareProfile(mine);
    if (streaming) await holdLimit(); // the stream was faster than the engine
  } catch (error) { console.error('[engine]', error.message); }
  push();
}
async function restartEngine(meanwhile = () => {}) {
  if (engine && engine.child) await engine.stop();
  meanwhile();
  engine = null;
  await startEngine();
}
/** Deletes unpacked programs of original Xbox games that no game uses any more. */
const sweep = () => sweepViews(((engine && engine.snapshot && engine.snapshot.gameLibraries && engine.snapshot.gameLibraries.locations) || [])).catch(() => 0);
/** Another version of the engine for original Xbox games, wanted by a new PassDeck. It is put in place at the next start. */
async function renewOriginals() {
  if (!originals.outdated || originals.busy || !settings.get('autoUpdate') || streaming || playing || direct || quitting) return;
  await originals.get().catch((error) => console.error('[originals]', error.message));
}

/** The downloads sign-in runs in a browser, which never asks for Steam's keyboard. So PassDeck does: once the
 *  browser has been in front for a moment, and when View + Menu are held. It stays open for the password. */
let signIn = null;
const typeInBrowser = () => system.steamKeyboard({ width: 1, height: 1, mode: 1 });
const signInPads = new PadWatch({ onHold: typeInBrowser });
function followSignIn(running) {
  if (running === !!signIn) return;
  if (!running) { clearInterval(signIn); signIn = null; signInPads.stop(); return; }
  let away = 0;
  signIn = setInterval(() => { away = window.isFocused() ? 0 : away + 1; if (away === 3) typeInBrowser(); }, 1000);
  signInPads.start();
}

/** Lets a Steam entry know at once whether to wait for the engine or to start the stream. */
function rememberInstalled(games) {
  if (!Array.isArray(games)) return;
  const ids = [...new Set(games.filter((g) => !isStaged(g) || startable(g)).flatMap((g) => [g.storeId, g.offerProductId]).filter(Boolean))].sort();
  if (ids.join() !== settings.get('onDevice').join()) settings.set({ onDevice: ids });
}

async function prepareProfile(e) {
  const snap = e.snapshot || {};
  if (snap.settings && !snap.settings.firstRunCompleted) await e.request('finish-local-setup');
  await syncMarket(e);
  // A crash during a stream must not leave the user's downloads slow for good.
  if (settings.get('heldLimit') !== null) await releaseLimit(e);
  await refreshRuntimes(e);
  await refreshBrowsers(e);
  sweep(); // PassDeck may have been closed during a game
  e.prepared = true;
  await continueDownloads(e);
}
async function afterBackend(e) {
  await e.request('account-refresh').catch(() => {});
  await refreshRuntimes(e);
  e.checked = true;
  await continueDownloads(e);
}
/** The engine leaves an unfinished download paused when PassDeck closes. Goes on with it once, unless the user paused it. */
async function continueDownloads(e) {
  const auth = (e && e.snapshot && e.snapshot.auth) || {};
  // A game started from Steam comes first: the engine does not start games while a download is being prepared.
  if (direct || !e || !e.prepared || !e.checked || e.continued || !auth.stored || auth.running) return;
  e.continued = true;
  const held = settings.get('paused');
  for (const d of e.snapshot.downloads || []) {
    if (d.status !== 'paused' || !d.canResumeRecovered || d.kind === 'content' || held.includes(d.id)) continue;
    await e.request('resume-download', d.id).catch((error) => console.error('[resume]', error.message));
  }
}
async function refreshRuntimes(e = engine) { runtimes = await e.request('runtime-families').catch(() => runtimes); push(); }
async function refreshBrowsers(e = engine) {
  browsers = await system.listBrowsers();
  const chosen = e.snapshot && e.snapshot.credentialStore && e.snapshot.credentialStore.browser;
  if (browsers.length && !(chosen && chosen.ready)) await e.request('set-signin-browser', browsers[0].key).catch(() => {});
  push();
}
async function syncMarket(e = engine) {
  const want = settings.get('market');
  const have = (e.snapshot && e.snapshot.settings && e.snapshot.settings.market) || 'neutral';
  if (want && have !== want) await e.request('set-store-market', have, want);
}

const need = () => {
  if (!engine || engine.status !== 'ready') throw new Error((engine && engine.error) || 'The download engine is still starting. Try again in a moment.');
  return engine;
};

// ---------------------------------------------------------------- downloads step aside for streams

const downloading = () => ((engine && engine.snapshot && engine.snapshot.downloads) || []).some((d) => d.status === 'running');

async function holdLimit() {
  if (!settings.get('slowDownloads') || settings.get('heldLimit') !== null || !engine || engine.status !== 'ready' || !engine.snapshot) return;
  const current = (engine.snapshot.settings && engine.snapshot.settings.downloadLimitMiB) || 0;
  const cap = settings.get('streamLimitMiB');
  if (current > 0 && current <= cap) return; // already slower than our cap
  settings.set({ heldLimit: current });
  try {
    await engine.request('update-settings', { downloadLimitMiB: cap });
    if (downloading()) notice('Downloads slowed down while you stream.');
  } catch { settings.set({ heldLimit: null }); }
}
async function releaseLimit(e = engine) {
  const held = settings.get('heldLimit');
  if (held === null || !e || e.status !== 'ready') return;
  await e.request('update-settings', { downloadLimitMiB: held });
  settings.set({ heldLimit: null });
}

// ---------------------------------------------------------------- game sessions

function followSession(op) {
  if (!playing || !op || op.kind !== 'launch' || op.requestId === playing.before) return;
  if (ACTIVE.includes(op.status)) {
    // Gaming Mode shows one window per Steam entry, so step aside once the game is up.
    if (op.status === 'running' && !over) stepAside();
    return;
  }
  const { started } = playing;
  gameOver();
  for (const wait of [3, 20, 90]) setTimeout(sweep, wait * 1000).unref(); // Windows' helpers can live on for a while
  showHub();
  // A failed start is reported by the play call itself.
  if (started && op.status === 'failed') { direct = null; notice(op.phase || 'The game closed with an error.', 'bad'); }
  else if (started && direct && !op.cloudSaveWarning) app.quit();
  else { leaving = !!(started && direct); direct = null; }
}
const pads = new PadWatch({ onHold: () => callUp() });
let pad = null; // the controller in use, while PassDeck has to read it itself
const reader = new PadReader({ onState: (state) => { pad = state; passPad(); } });
function passPad() {
  if (window && !window.isDestroyed()) (cloud && cloud.active ? cloud.view : window).webContents.send('pad', pad);
}
function stepAside() {
  if (window.isVisible()) window.hide();
  reader.stop();
  pads.start();
}
/** The player held View + Menu in an installed game, or opened PassDeck again. */
function callUp() {
  pads.stop();
  over = true;
  showHub();
  push();
}
function gameOver() { playing = null; over = false; pads.stop(); }
function showHub() {
  if (!window || window.isDestroyed()) return;
  reader.start();
  if (!window.isVisible()) window.show();
  window.setFullScreen(!process.env.PASSDECK_WINDOWED);
  window.focus();
}

// ---------------------------------------------------------------- calls from the interface

const str = (v, re) => { if (typeof v !== 'string' || !re.test(v)) throw new Error('Invalid request'); return v; };
const ID = /^[A-Za-z0-9_-]{1,128}$/;
const onDevice = (id) => ((engine.snapshot && engine.snapshot.games) || []).find((g) => g.id === id);
const libraryRows = () => (engine.snapshot && engine.snapshot.gameLibraries && engine.snapshot.gameLibraries.locations) || [];
const place = () => ({ market: settings.get('market') || 'US', language: LANGUAGE });

const calls = {
  boot: async () => { drives = await system.removableDrives(); return view(); },
  catalog: async ({ force } = {}) => { const { antiCheat, ...data } = await catalog.load({ ...place(), force: !!force }); return data; },
  describe: ({ id }) => catalog.describe(str(id, PRODUCT), settings.get('market') || 'US', LANGUAGE),
  media: ({ ids }) => catalog.media(Array.isArray(ids) ? ids.map(String) : [], place()),
  store: ({ force, genre } = {}) => {
    if (genre && !GENRES.includes(genre)) throw new Error('Unknown category');
    return store.load({ ...place(), force: !!force, genre: genre || null });
  },
  'store-search': ({ query }) => store.search(query, place()),
  // The saved list at first; `fresh` asks the engine, which checks the account's licences.
  owned: async ({ fresh } = {}) => {
    if (!fresh) return owned.saved(place().market);
    const e = need();
    if (!(e.snapshot && e.snapshot.auth && e.snapshot.auth.stored)) return null;
    return withLicences(() => owned.refresh((...args) => e.request(...args), place()));
  },
  // Buying is up to the player, on Microsoft's own page.
  'store-open': ({ id, title } = {}) => cloud.open({ kind: 'store', id: id ? str(id, PRODUCT) : null, title: String(title || '').slice(0, 200), locale: LOCALES[place().market] || 'en-us' }),
  'steam-add': async ({ game }) => { try { return await steam.add(game); } finally { push(); } },
  'steam-list': async () => { await steam.refresh(); push(); },
  'start-cancel': () => { direct = null; push(); continueDownloads(engine); },

  settings: async (patch) => {
    const clean = {};
    if ('market' in patch) clean.market = str(patch.market, /^[A-Z]{2}$/);
    for (const k of ['downloads', 'slowDownloads', 'microphone', 'hardwareVideo', 'directPicture', 'autoUpdate', 'noticeAccepted']) if (k in patch) clean[k] = !!patch[k];
    if ('streamLimitMiB' in patch) clean.streamLimitMiB = Math.min(100, Math.max(0.25, Number(patch.streamLimitMiB) || 1));
    settings.set(clean);
    if (clean.downloads === false && engine && engine.child) await engine.stop();
    if (clean.downloads === true) startEngine();
    if (clean.market && engine && engine.status === 'ready') await syncMarket();
    push();
    return view();
  },

  'cloud-open': ({ id, title } = {}) => {
    if (direct) direct.begun = true;
    cloud.open({ id: id ? str(id, PRODUCT) : null, title: String(title || '').slice(0, 200), locale: LANGUAGE.toLowerCase(), fromSteam: !!direct });
  },
  'cloud-sign-out': () => cloud.signOut(),

  // Everything the download setup screen needs, freshly checked.
  setup: async () => {
    if (engine && engine.status === 'ready') { await refreshBrowsers(); await refreshRuntimes(); }
    drives = await system.removableDrives();
    return view();
  },
  'browser-install': async () => {
    if (busy.browser) return;
    busy.browser = 'Starting'; push();
    try { await system.installBrowser((line) => { busy.browser = line; push(); }); await refreshBrowsers(need()); }
    finally { delete busy.browser; push(); }
  },
  'sign-in': async () => { await withLicences(() => account.signIn(need())); await refreshRuntimes(); },
  'sign-in-cancel': () => need().request('cancel-login'),
  'sign-out': async () => { await account.signOut(need()); signInAgain = false; owned.clear(); push(); },
  'runtime-install': async () => {
    if (busy.runtime) return;
    busy.runtime = 'Checking the latest runtime'; push();
    try {
      const review = await need().request('runtime-family-check', 'nexus', RUNTIME_POLICY);
      if (!review.installSupported || !review.available) throw new Error(review.error || 'No compatible game runtime is available right now.');
      busy.runtime = 'Downloading'; push();
      await engine.request('runtime-family-install', 'nexus', review.available.candidateSha256, RUNTIME_POLICY);
      await refreshRuntimes();
    } finally { delete busy.runtime; push(); }
  },

  plan: async ({ id }) => {
    const plan = await withLicences(() => need().request('install-plan', str(id, PRODUCT)));
    const choice = (plan.choices || [])[0];
    const bytes = choice ? choice.installBytes || choice.downloadBytes || 0 : 0;
    const best = pickLibrary(plan, bytes);
    return {
      market: plan.market, choices: plan.choices || [], unavailable: plan.unavailableReason || null, bytes, library: best ? best.id : null,
      libraries: ((plan.gameLibraries && plan.gameLibraries.locations) || []).map((l) => ({
        id: l.id, name: l.id === 'default' ? 'Internal storage' : l.name, available: l.available !== false,
        free: l.availableBytes ?? (l.id === 'default' ? plan.availableBytes : null) ?? null })),
    };
  },
  install: ({ productId, contentId, market, libraryId }) => need().request('start-install', {
    productId: str(productId, PRODUCT), selectedContentId: str(contentId, /^[0-9a-fA-F-]{36}$/),
    selectionMarket: str(market, /^[A-Z]{2}$/), libraryId: str(libraryId || 'default', /^[a-z0-9-]{1,80}$/) }),
  download: async ({ id, action }) => {
    str(id, ID);
    const others = settings.get('paused').filter((x) => x !== id);
    if (action === 'pause') { await need().request('pause-download', id); return settings.set({ paused: [...others, id].slice(-50) }); }
    if (action === 'resume') { await need().request('resume-download', id); return settings.set({ paused: others }); }
    if (action === 'cancel') return need().request('cancel-download', id, 'keep');
    if (action === 'dismiss') return need().request('remove-download', id);
    throw new Error('Invalid request');
  },

  // Answers once the game is really running; followSession hides and shows the hub.
  play: async ({ gameId, id, battleye }) => {
    const args = [str(gameId, ID)];
    const steam = steamContext(process.env);
    if (steam || battleye) args.push(steam);
    if (battleye) args.push('install-battleye-lutris'); // the player agreed to this download
    const before = need().snapshot && engine.snapshot.gameOperation && engine.snapshot.gameOperation.requestId;
    playing = { before, started: false };
    if (direct) direct.begun = true;
    try {
      await keepSavesHere((...a) => engine.request(...a), onDevice(gameId));
      await setWay((...a) => engine.request(...a), onDevice(gameId), settings.get('directPicture') ? directWay(process.env) : '');
      await engine.request('launch-game', ...args);
      if (playing) playing.started = true;
      if (id) settings.played(str(id, PRODUCT), 'device');
    } catch (error) { gameOver(); if (direct) direct = error.code === 'BATTLEYE_INSTALL_CONFIRMATION' ? direct : null; showHub(); throw error; }
  },
  'warning-read': async ({ id, text }) => {
    await need().request('acknowledge-cloud-warning', String(id).slice(0, 200), String(text).slice(0, 8000));
    if (leaving) app.quit();
  },
  // `stay` keeps PassDeck open afterwards, also when Steam started the game.
  stop: async ({ stay } = {}) => {
    const op = need().snapshot && engine.snapshot.gameOperation;
    const was = direct;
    if (stay) direct = null;
    try { await engine.request('cancel-game', ...(op && op.requestId ? [op.requestId] : [])); } catch (error) { direct = was; throw error; }
  },
  'game-return': ({ keyboard } = {}) => {
    if (!playing || !over) return;
    over = false;
    stepAside();
    push();
    if (keyboard) setTimeout(() => system.steamKeyboard({ width: 1, height: 1 }), 600); // once the game has the screen again
  },
  'remove-preview': async ({ gameId }) => {
    const e = need(), game = onDevice(str(gameId, ID));
    if (!isStaged(game)) return e.request('game-removal-preview', gameId);
    await stagedFolder(game, libraryRows());
    return { deleteReview: '0', neverRan: !startable(game) };
  },
  remove: ({ gameId, review }) => {
    const e = need(), game = onDevice(str(gameId, ID));
    if (isStaged(game)) return removeStaged((...args) => e.request(...args), game, libraryRows());
    return e.request('delete-game-files', gameId, str(review, /^[0-9:-]{1,200}$/));
  },

  'library-add': async ({ dir }) => {
    drives = await system.removableDrives();
    const drive = drives.find((d) => d.dir === dir);
    if (!drive) throw new Error('That drive is no longer connected, or it is not formatted for games.');
    await fs.promises.mkdir(drive.games, { recursive: true, mode: 0o755 });
    return need().request('add-game-library', drive.games);
  },
  'library-default': ({ id }) => need().request('set-default-game-library', str(id, /^[a-z0-9-]{1,80}$/)),
  'engine-restart': () => restartEngine(),
  // The engine that can also start original Xbox games takes the place of the usual one, and leaves it again.
  'originals-add': async () => {
    await originals.get();
    if (playing) return { later: true }; // startEngine() puts it in place the next time
    await restartEngine();
    if (!settings.get('downloads') || (engine && engine.status === 'ready')) return {};
    await restartEngine(() => originals.remove());
    throw new Error('The engine for original Xbox games does not run on this device, so PassDeck uses the usual one again.');
  },
  'originals-remove': async () => {
    if (playing) throw new Error('Leave your game first.');
    await restartEngine(() => originals.remove());
  },
  'update-check': () => updater.check({ asked: true }),
  'update-install': () => updater.install(),
  // bin/passdeck puts the new version in place and starts it.
  'update-restart': () => {
    if (playing || streaming) throw new Error('Leave your game first, then restart PassDeck.');
    updater.restart();
    app.quit();
  },
  // The first page is on screen. Until this is said, bin/passdeck would go back to the version before an update.
  shown: async () => {
    const version = await updater.confirm(), { skipped } = updater;
    if (version) notice(`PassDeck was updated to ${version}.`, 'good');
    else if (skipped && settings.get('skipped') !== skipped) {
      settings.set({ skipped });
      notice(`PassDeck ${skipped} did not start on this device, so you are back on ${updater.current}. Nothing else changed.`, 'bad');
    }
  },
  keyboard: (rect) => system.steamKeyboard(rect || {}),
  quit: () => app.quit(),
};

for (const [name, fn] of Object.entries(calls)) {
  ipcMain.handle(`app:${name}`, async (event, payload) => {
    if (!window || event.sender !== window.webContents) throw new Error('Not allowed');
    try { return { ok: true, value: await fn(payload || {}) }; }
    catch (error) { return { ok: false, code: error.code || null, message: error.message }; }
  });
}

// ---------------------------------------------------------------- lifecycle

function createWindow() {
  window = new BrowserWindow({
    width: 1280, height: 800, show: false, title: 'PassDeck', backgroundColor: '#0b0e0c',
    fullscreen: !process.env.PASSDECK_WINDOWED, autoHideMenuBar: true, icon: path.join(__dirname, 'ui/icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), sandbox: true, contextIsolation: true, nodeIntegration: false, spellcheck: false,
      autoplayPolicy: 'no-user-gesture-required' }, // a controller button does not count as a gesture; trailers start only when chosen
  });
  Menu.setApplicationMenu(null);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.once('ready-to-show', () => window.show());
  window.loadFile(path.join(__dirname, 'ui/index.html'));
  cloud = new Cloud({
    window, settings,
    onOpen: ({ kind, id }) => { if (kind === 'game') { streaming = true; if (id) settings.played(id, 'cloud'); holdLimit(); } push(); },
    onClose: (reason, kind, stay) => {
      streaming = false;
      releaseLimit().catch(() => {});
      passPad();
      if (reason) notice(reason, 'bad');
      if (direct && !reason && !stay && kind === 'game') return app.quit();
      direct = null;
      if (kind === 'store') window.webContents.send('shopped');
      push();
    },
    onBlocked: () => notice('That link leaves Xbox, so it was not opened.'),
  });
  ipcMain.handle('cloud:keyboard', (event, field) => cloud.active && event.sender === cloud.view.webContents && system.steamKeyboard(field || {}));
}

// Only one PassDeck runs at a time. A game started from Steam takes over from an idle one, so
// that Steam's entry is the one on screen; it never interrupts a stream or a running game.
const only = () => app.requestSingleInstanceLock(wanted ? { play: wanted.id } : {});
const isOnly = only();
if (!isOnly && !wanted) app.quit();
async function takeOver() {
  for (let i = 0; i < 100; i++) { // an idle one closes within a few seconds
    await new Promise((resolve) => setTimeout(resolve, 250));
    if (only()) return true;
  }
  return false;
}
app.on('second-instance', (_event, _argv, _dir, data) => {
  if (!data || !data.play) return playing ? callUp() : showHub();
  if (quitting) return undefined;
  if (!playing && !(cloud && cloud.active)) return app.quit();
  if (data.play !== refused) { refused = data.play; notice('Leave this game before you start another one.', 'bad'); }
  return undefined;
});
app.whenReady().then(async () => {
  if (!isOnly && !(wanted && await takeOver())) return app.quit();
  createWindow();
  reader.start();
  steam.refresh().then(() => { push(); return steam.repair(); }).catch((error) => console.error('[pictures]', error.message));
  startEngine();
  updater.start();
  setTimeout(renewOriginals, 40000).unref();
  setInterval(push, 15000).unref();
});
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (event) => {
  pads.stop();
  reader.stop();
  followSignIn(false);
  updater.close();
  originals.close();
  if (quitting || !engine || !engine.child) return;
  event.preventDefault();
  quitting = true;
  push();
  (cloud && cloud.active ? releaseLimit().catch(() => {}) : Promise.resolve())
    .then(() => engine.stop())
    .then(async () => { for (let i = 0; i < 5 && await sweep(); i++) await new Promise((resolve) => setTimeout(resolve, 1000)); })
    .finally(() => app.quit());
});
