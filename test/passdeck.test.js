'use strict';
// node --test   (needs Node 22 or newer; no packages, no network, no account)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { execFileSync } = require('node:child_process');

const { Engine, FrameReader, encodeFrame, steamContext, coreEnv, profilePath } = require('../app/lib/engine');
const { Catalog, merge, single, markAntiCheat, antiCheatIndex, titleKey, project, rows, mediaOf } = require('../app/lib/catalog');
const { Store, idsOf, LOCALES } = require('../app/lib/store');
const { Owned, read: readOwned, combine } = require('../app/lib/owned');
const { SteamLibrary, playArgument, clean } = require('../app/lib/steam');
const { PadWatch, PadReader, buttonNumbers } = require('../app/lib/pads');
const { readQualities, readPieces, choose } = require('../app/ui/trailer');
const { decide, pickLibrary, progressOf, controlsOf } = require('../app/lib/route');
const { parseBrowsers, parseMounts, steamKeyboard } = require('../app/lib/system');
const { Settings } = require('../app/lib/settings');
// cloud.js only needs Electron once a window exists.
const load = Module._load;
Module._load = (name, ...rest) => (name === 'electron' ? {} : load(name, ...rest));
const { launchUrl, storeUrl, hostAllowed } = require('../app/lib/cloud');
Module._load = load;

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const ID = (n) => `9N${String(n).padStart(10, '0')}`;
const raw = (n, name, extra = {}) => ({ StoreId: ID(n), name, productKind: 'GAME', ...extra });

// ---------------------------------------------------------------- what the main button does

const both = { ids: ['A', 'B'], cloud: { id: 'A' }, pc: { id: 'B', bytes: 1 } };
const state = (extra) => ({ games: [], downloads: [], online: true, downloadsEnabled: true, ...extra });
const cases = [
  ['cloud and PC', both, {}, 'cloud', ['install']],
  ['cloud only', { ids: ['A'], cloud: { id: 'A' }, pc: null }, {}, 'cloud', []],
  ['PC only', { ids: ['B'], cloud: null, pc: { id: 'B' } }, {}, 'install', []],
  ['installed', both, { games: [{ storeId: 'B', installState: 'ready' }] }, 'play', ['cloud', 'remove']],
  ['installed and offline', both, { online: false, games: [{ storeId: 'B', installState: 'ready' }] }, 'play', ['remove']],
  ['streams while it downloads', both, { downloads: [{ productId: 'B', status: 'running', downloadedBytes: 1, totalBytes: 4 }] }, 'cloud', ['downloads']],
  ['PC only, downloading', { ids: ['B'], cloud: null, pc: { id: 'B' } }, { downloads: [{ productId: 'B', status: 'paused' }] }, 'downloads', []],
  ['unfinished install', both, { games: [{ storeId: 'B', installState: 'incomplete' }] }, 'downloads', ['cloud', 'remove']],
  ['not installed and offline', both, { online: false }, 'none', []],
  ['downloads turned off', both, { downloadsEnabled: false }, 'cloud', []],
  ['anti-cheat blocks the PC version', { ids: ['B'], cloud: null, pc: { id: 'B', blocked: true } }, {}, 'none', ['install']],
  ['blocked on PC, still in the cloud', { ...both, pc: { id: 'B', blocked: true } }, {}, 'cloud', ['install']],
  ['only in the store', { ...both, shop: true, price: { now: 5, full: 10 } }, {}, 'buy', []],
  ['only in the store, but installed', { ...both, shop: true }, { games: [{ storeId: 'B', installState: 'ready' }] }, 'play', ['cloud', 'remove']],
  ['in Game Pass, also for sale', { ...both, price: { now: 5, full: 10 } }, {}, 'cloud', ['install', 'buy']],
  ['in Game Pass, free for everyone', { ...both, price: { now: 0, full: 0 } }, {}, 'cloud', ['install']],
  ['owned games are not sold again', { ...both, owned: true, price: { now: 5, full: 10 } }, {}, 'cloud', ['install']],
  ['owned, console only', { ids: ['A'], cloud: null, pc: null, owned: true }, {}, 'none', []],
];
for (const [name, game, s, primary, secondary] of cases) {
  test(`main button: ${name}`, () => {
    const r = decide(game, state(s));
    assert.deepEqual([r.primary, r.secondary], [primary, secondary]);
  });
}

test('download progress: read from a row exactly as the real engine writes it', () => {
  // From nexus-launcher 0.6.4, src/core_install_job.rs, download_telemetry_only_shows_measured_rate_and_fresh_optional_counters.
  const row = { progress: 50.0, transferRate: null, totalBytes: 16, downloadedBytes: 8, bytesPerSecond: 4, etaBytesPerSecond: null, networkBytes: 3, reusedBytes: 5 };
  assert.equal(progressOf({ ...row, status: 'running', phase: 'downloading' }), 0.5);
  assert.equal(progressOf({ ...row, status: 'running', phase: 'metadata', totalBytes: null, downloadedBytes: 0 }, 40), null, 'no size yet: nothing is claimed');
  assert.equal(progressOf({ status: 'paused', downloadedBytes: 10 }, 40), 0.25, 'after a restart the listed size fills in');
  assert.equal(progressOf({ status: 'paused', downloadedBytes: 10 }), null);
  assert.equal(progressOf({ status: 'paused', downloadedBytes: 50 }, 40), 1);
});
test('download buttons: only what the engine accepts at that moment', () => {
  const can = (d) => controlsOf(d).join();
  assert.equal(can({ status: 'queued', canCancel: true, canPause: false }), 'cancel');
  assert.equal(can({ status: 'running', phase: 'metadata', canPause: false, canCancel: false }), '');
  assert.equal(can({ status: 'running', phase: 'downloading', canPause: true, canCancel: true }), 'pause,cancel');
  assert.equal(can({ status: 'running', phase: 'downloading', canPause: true, canCancel: true, controlPending: true }), '');
  assert.equal(can({ status: 'paused', canPause: true, canCancel: true }), 'resume,cancel');
  assert.equal(can({ status: 'paused', recovered: true, canResumeRecovered: true }), 'resume');
});

test('storage: keeps the default when it fits, else the roomiest that does', () => {
  const plan = (free) => ({ gameLibraries: { locations: [{ id: 'default', default: true, availableBytes: free }, { id: 'sd', availableBytes: 400 }, { id: 'off', available: false, availableBytes: 9999 }] } });
  assert.equal(pickLibrary(plan(500), 100).id, 'default');
  assert.equal(pickLibrary(plan(50), 100).id, 'sd');
  assert.equal(pickLibrary(plan(50), 5000), null);
});

// ---------------------------------------------------------------- catalog

test('catalog: joins store editions, keeps real editions and add-ons apart', () => {
  assert.equal(titleKey('Halo™ Infinite (Windows)'), titleKey('Halo Infinite'));
  assert.notEqual(titleKey('Doom Eternal Deluxe Edition'), titleKey('Doom Eternal'));
  const list = [raw(1, 'Sea of Thieves', { xCloudSupportsTouch: true }), raw(2, 'Sea of Thieves for Windows', { pcDownloadSizeInBytes: 5 }), raw(3, 'Starfall Add-On', { productKind: 'DURABLE' }), raw(4, 'Other')].map(project);
  const games = merge(list, [ID(2), ID(3), ID(4)], [ID(1)]);
  assert.deepEqual(games.map((g) => g.title), ['Sea of Thieves', 'Other']);
  assert.deepEqual([games[0].cloud.id, games[0].pc.id, games[0].ids], [ID(1), ID(2), [ID(1), ID(2)]]);
  assert.deepEqual(rows(games, { recent: [ID(2), ID(1), 'gone'], popular: [], popularPc: [ID(4)] }), { recent: [ID(1)], popular: [ID(4)] });
});

test('catalog: placeholder release dates are dropped', () => {
  assert.equal(project(raw(1, 'X', { releaseDate: '9998-12-31T00:00:00+00:00' })).released, null);
  assert.equal(project(raw(1, 'X', { releaseDate: '2021-12-08T00:00:00+00:00' })).released.slice(0, 4), '2021');
});

test('catalog: pictures only from the Microsoft store', () => {
  assert.equal(project(raw(1, 'X', { posterImage: { uri: 'https://evil.example/x.png' } })).poster, null);
  assert.equal(project(raw(1, 'X', { posterImage: { uri: '//store-images.s-microsoft.com/a?w=1' } })).poster, 'https://store-images.s-microsoft.com/a');
});

test('anti-cheat: denied blocks, broken warns, editions still match', () => {
  const games = ['Call of Duty®: Black Ops 7 - Cross-Gen Bundle', 'Call of Duty®: Modern Warfare® II - Cross-Gen Bundle', 'Halo Infinite'].map((title) => ({ title, pc: {} }));
  markAntiCheat(games, antiCheatIndex([{ name: 'Call of Duty: Black Ops 7', status: 'Denied' }, { name: 'Call of Duty: Modern Warfare II (2022)', status: 'Broken' }, { name: 'Halo Infinite', status: 'Supported' }, null]));
  assert.deepEqual(games.map((g) => g.pc), [{ blocked: true }, { risky: true }, {}]);
});

test('catalog: caches, falls back when offline, and needs only the two main lists', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-')), 'catalog.json');
  let online = true, calls = 0, clock = 1e12;
  const fetchFn = async (url, init = {}) => {
    calls++;
    if (!online) throw new Error('offline');
    const ok = (body) => ({ ok: true, json: async () => body });
    if (url.includes('fdd9e2a7')) return ok([{}, { id: ID(1) }]);
    if (url.includes('29a81209')) return ok([{}, { id: ID(2) }]);
    if (url.includes('/products')) return ok({ Products: Object.fromEntries(JSON.parse(init.body).Products.map((id, i) => [id, { ...raw(0, `Game ${i}`), StoreId: id }])) });
    return { ok: false, status: 500 };
  };
  const make = () => new Catalog({ file, fetchFn, now: () => clock });
  const q = { market: 'US', language: 'en-US' };
  assert.equal((await make().load(q)).games.length, 2);
  const before = calls;
  await make().load(q);
  assert.equal(calls, before, 'a fresh cache needs no network');
  clock += 13 * 3600e3; online = false;
  assert.equal((await make().load(q)).stale, true);
  await assert.rejects(make().load({ ...q, market: 'GB' }), /offline/);
});

// ---------------------------------------------------------------- store, owned games, Steam entries

const usd = (msrp, sale) => ({ msrp: { value: msrp, currencyCode: 'USD' }, ...(sale === undefined ? {} : { anonymousDiscountPrice: { value: sale, currencyCode: 'USD' } }) });
const picture = { uri: 'https://store-images.s-microsoft.com/a' };
const q = { market: 'US', language: 'en-US' };

test('prices: what anyone pays today, or none at all', () => {
  const price = (approximatePrices) => project(raw(1, 'X', { approximatePrices })).price;
  assert.deepEqual(price(usd(59.99, 17.99)), { now: 17.99, full: 59.99, currency: 'USD' });
  assert.deepEqual(price(usd(20)), { now: 20, full: 20, currency: 'USD' });
  assert.deepEqual(price(usd(0)), { now: 0, full: 0, currency: 'USD' });
  assert.equal(price(undefined), null);
});

test('game page: one set of photos, and trailers at their new address', async () => {
  const shot = (place, n, extra) => ({ ImagePurpose: 'Screenshot', ImagePositionInfo: place, Width: 1920, Height: 1080, Uri: `//store-images.s-microsoft.com/image/${n}`, ...extra });
  const at = (n) => `https://store-images.s-microsoft.com/image/${n}`;
  const product = { ProductId: ID(1), LocalizedProperties: [{
    Images: [shot('Desktop/0', 'd0'), shot('Xbox/2', 'x2'), shot('Xbox/0', 'x0', { Caption: ' A ship ' }), shot('Xbox/1', 'x1'), shot('Xbox/3', 'tall', { Width: 600 }), { ...shot('', 'cover'), ImagePurpose: 'Poster' },
      shot('Xbox/4', 'bad', { Uri: 'https://example.com/a.png' })],
    CMSVideos: [{ HLS: 'https://cdn-dynmedia-1.microsoft.com/is/content/a-AVS.m3u8?packagedStreaming=true', Caption: 'Launch', PreviewImage: { Uri: '//store-images.s-microsoft.com/image/v' } },
      { HLS: 'https://cdn.trailers.xboxservices.com/trailers/b/manifest.m3u8' }, { HLS: 'https://example.com/c.m3u8' }, {}] }] };
  const media = mediaOf(product);
  assert.deepEqual(media.photos, [{ url: at('x0'), text: 'A ship' }, { url: at('x1'), text: '' }, { url: at('x2'), text: '' }]);
  assert.deepEqual(media.videos, [
    { url: 'https://cdn.trailers.xboxservices.com/trailers/00000000-0000-0000-0000-000000000000/is/content/a-AVS.m3u8?packagedStreaming=true', title: 'Launch', image: at('v') },
    { url: 'https://cdn.trailers.xboxservices.com/trailers/b/manifest.m3u8', title: 'Trailer', image: null }]);
  assert.deepEqual(mediaOf({}), { videos: [], photos: [] });

  // The first edition may have none of its own.
  const catalog = new Catalog({ file: '', fetchFn: async () => ({ ok: true, json: async () => ({ Products: [product, { ProductId: ID(2) }] }) }) });
  assert.deepEqual(await catalog.media([ID(2), ID(1), 'x'], q), media);
  await assert.rejects(catalog.media(['x'], q), /Unknown game/);
});

test('trailers: reads both kinds of lists', () => {
  const base = 'https://cdn.trailers.xboxservices.com/trailers/a/manifest.m3u8';
  const film = readQualities(['#EXTM3U', '#EXT-X-MEDIA:TYPE=AUDIO,URI="Audio/0/m.m3u8",GROUP-ID="audio",NAME="A, B",DEFAULT=YES',
    '#EXT-X-STREAM-INF:BANDWIDTH=9000000,AVERAGE-BANDWIDTH=5000000,CODECS="avc1.64002A,mp4a.40.2",RESOLUTION=1920x1080,AUDIO="audio"', 'https://cdn.trailers.xboxservices.com/v/1.m3u8', '',
    '#EXT-X-STREAM-INF:BANDWIDTH=700000,CODECS="avc1.4D401F,mp4a.40.2",RESOLUTION=640x360,AUDIO="audio"', 'Video/1/m.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,CODECS="avc1.4D401F,mp4a.40.2",RESOLUTION=1280x720,AUDIO="audio"', 'Video/2/m.m3u8'].join('\r\n'), base);
  assert.equal(film.sound, 'https://cdn.trailers.xboxservices.com/trailers/a/Audio/0/m.m3u8');
  assert.equal(film.codecs, 'avc1.64002A,mp4a.40.2');
  assert.deepEqual(film.qualities.map((x) => [x.lines, x.rate]), [[360, 7e5], [720, 3e6], [1080, 5e6]]);
  assert.equal(film.qualities[0].url, 'https://cdn.trailers.xboxservices.com/trailers/a/Video/1/m.m3u8');

  const lines = (...args) => choose(film.qualities, ...args).lines;
  assert.deepEqual([lines(720, 0), lines(1080, 0), lines(1080, 2e7), lines(720, 2e7), lines(1080, 2e6), lines(1080, 1e5), lines(100, 2e7)], [720, 720, 1080, 720, 360, 360, 360]);

  assert.deepEqual(readPieces('#EXTM3U\n#EXT-X-MAP:URI="f.mp4",BYTERANGE="100@0"\n#EXTINF:6,\n#EXT-X-BYTERANGE:50@100\nf.mp4\n#EXTINF:4.5,\n#EXT-X-BYTERANGE:20\nf.mp4\n#EXT-X-ENDLIST', 'https://x.test/a/m.m3u8'), {
    head: { url: 'https://x.test/a/f.mp4', range: 'bytes=0-99' }, length: 10.5,
    pieces: [{ url: 'https://x.test/a/f.mp4', range: 'bytes=100-149', start: 0, end: 6 }, { url: 'https://x.test/a/f.mp4', range: 'bytes=150-169', start: 6, end: 10.5 }] });
  const whole = readPieces('#EXT-X-MAP:URI="init.cmfi"\n#EXTINF:7,\n1.cmfv\n#EXT-X-MAP:URI="init.cmfi"\n#EXTINF:7,\n2.cmfv', 'https://x.test/a/m.m3u8');
  assert.deepEqual([whole.head.url, whole.head.range, whole.pieces.map((x) => [x.url.slice(-6), x.range, x.end])], ['https://x.test/a/init.cmfi', null, [['1.cmfv', null, 7], ['2.cmfv', null, 14]]]);
});

test('store: a product knows whether it runs here', () => {
  const shape = (extra) => { const g = single(project(raw(1, 'X', extra))); return [!!g.pc, !!g.cloud]; };
  assert.deepEqual(shape({ availablePlatforms: ['PC'], xCloudIsStreamable: true }), [true, true]);
  assert.deepEqual(shape({ availablePlatforms: ['XboxSeriesX'] }), [false, false]);
});

test('store: rows hold what their title says, and one failed list does not empty the page', async () => {
  const lists = { Deal: [1, 2], TopPaid: [2, 3, 4], TopFree: [4] };
  const prices = { [ID(1)]: usd(10, 5), [ID(2)]: usd(10), [ID(3)]: usd(20), [ID(4)]: usd(0) };
  let failing = '', asked = 0;
  const fetchFn = async (url) => {
    asked++;
    const list = new URL(url).searchParams.get('listName');
    if (list === failing || failing === 'all') return { ok: false, status: 403 };
    return { ok: true, json: async () => ({ productsList: [...lists[list].map((n) => ({ productId: ID(n) })), { productId: 'XP8BT8DW290MPQX' }] }) };
  };
  const catalog = { products: async (ids) => [...new Set(ids)].map((id) => single(project({ StoreId: id, name: id, productKind: 'GAME', posterImage: picture, approximatePrices: prices[id] }))) };
  const store = new Store({ catalog, fetchFn });
  assert.deepEqual((await store.load(q)).rows, { deals: [ID(1)], best: [ID(2), ID(3)], free: [ID(4)] });
  const before = asked;
  await store.load(q);
  assert.equal(asked, before, 'kept for a while');
  failing = 'Deal';
  assert.deepEqual((await store.load({ ...q, force: true })).rows, { deals: [], best: [ID(2), ID(3)], free: [ID(4)] });
  failing = 'all';
  await assert.rejects(store.load({ ...q, force: true }), /answered 403/);
});

test('store: each category is asked for by name and kept apart from the whole store', async () => {
  const asked = [];
  const fetchFn = async (url) => {
    const genre = new URL(url).searchParams.get('filteredCategories');
    asked.push(genre);
    return { ok: true, json: async () => ({ productsList: [{ productId: ID(genre === 'AllProducts' ? 1 : 2) }] }) };
  };
  const catalog = { products: async (ids) => [...new Set(ids)].map((id) => single(project({ StoreId: id, name: id, productKind: 'GAME', posterImage: picture, approximatePrices: usd(10) }))) };
  const store = new Store({ catalog, fetchFn });
  assert.deepEqual((await store.load(q)).rows.best, [ID(1)]);
  assert.deepEqual((await store.load({ ...q, genre: 'Racing & flying' })).rows.best, [ID(2)]);
  assert.deepEqual([...new Set(asked)], ['AllProducts', 'Racing & flying']);
  const before = asked.length;
  assert.deepEqual((await store.load(q)).rows.best, [ID(1)]);
  assert.deepEqual((await store.load({ ...q, genre: 'Racing & flying' })).rows.best, [ID(2)]);
  assert.equal(asked.length, before, 'both are kept');
});

test('store: search skips desktop programs and one-letter questions', async () => {
  const catalog = { products: async (ids) => ids };
  const store = new Store({ catalog, fetchFn: async () => ({ ok: true, json: async () => ({ Results: [{ Products: [{ ProductId: ID(5).toLowerCase() }, { ProductId: 'XP8BT8DW290MPQX' }] }, {}] }) }) });
  assert.deepEqual(await store.search('halo', q), [ID(5)]);
  assert.deepEqual(await store.search(' h ', q), []);
  assert.deepEqual(idsOf([null, {}, { productId: ID(1) }]), [ID(1)]);
  assert.deepEqual([LOCALES.US, LOCALES.SA, LOCALES.DE], ['en-us', 'ar-sa', 'de-de']);
});

test('owned games: reads every page, waits when the account is busy, drops bundle wrappers', async () => {
  const calls = [], waits = [];
  const pages = { null: { products: [{ productId: 'A' }, { productId: 'W', ownedBundleRefs: ['A'] }], cursor: 'c1' }, c1: { products: [{ productId: 'B', ownedBundleRefs: ['gone'] }], cursor: null } };
  let busy = 2;
  const request = async (...args) => {
    calls.push(args);
    if (busy-- > 0) throw Object.assign(new Error('busy'), { code: 'PROFILE_BUSY' });
    return pages[args[2]];
  };
  assert.deepEqual((await readOwned(request, async (ms) => waits.push(ms))).map((p) => p.productId), ['A', 'B']);
  assert.deepEqual(calls.at(-1), ['account-library', 'owned', 'c1', false, null]);
  assert.deepEqual(waits, [1500, 3000]);
  await assert.rejects(readOwned(async () => { throw Object.assign(new Error('signed out'), { code: 'NOT_SIGNED_IN' }); }), /signed out/);
});

test('owned games: the engine decides what can be installed; delisted games stay', () => {
  const store = single(project(raw(1, 'Known', { availablePlatforms: ['PC'], xCloudIsStreamable: true })));
  const [known, gone, consoleOnly] = combine([
    { productId: ID(1), title: 'Known', installability: 'unsupported' }, { productId: ID(2), title: 'Delisted', installability: 'supported', posterUrl: 'https://evil.example/x.png' },
    { productId: ID(3), title: 'Console', installability: 'unsupported' }, { productId: ID(4) }], [store]);
  assert.deepEqual([known.pc, known.cloud.id, known.owned], [null, ID(1), true]);
  assert.deepEqual([gone.pc, gone.poster], [{ id: ID(2), bytes: 0 }, null]);
  assert.deepEqual([consoleOnly.pc, consoleOnly.cloud], [null, null]);
});

test('owned games: saved for the next start, per region, and gone after signing out', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-')), 'owned.json');
  const catalog = { products: async () => { throw new Error('offline'); } };
  await new Owned({ file, catalog }).refresh(async () => ({ products: [{ productId: ID(1), title: 'Mine', installability: 'supported' }] }), q);
  const next = new Owned({ file, catalog });
  assert.deepEqual([next.saved('US').map((g) => g.title), next.saved('GB')], [['Mine'], null]);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  next.clear();
  assert.deepEqual([fs.existsSync(file), new Owned({ file, catalog }).saved('US')], [false, null]);
});

test('steam entries: only a real product id starts a game, and only known fields are kept', () => {
  assert.equal(playArgument(['electron', 'app', '--play=9NP1P1WFS0LB']), '9NP1P1WFS0LB');
  for (const bad of ['--play=../../etc/pw', '--play=9np1p1wfs0lb', '--play=', '--play=9NP1P1WFS0LB;x']) assert.equal(playArgument([bad]), null, bad);
  const game = clean({ id: ID(1), ids: [ID(2), '../x'], title: ' A ', poster: 'https://evil.example/x.png', tile: 'https://store-images.s-microsoft.com/t', pc: { id: ID(2), bytes: 5 }, cloud: { id: 'nope' }, other: 1 });
  assert.deepEqual([game.ids, game.title, game.poster, game.tile, game.pc, game.cloud, 'other' in game], [[ID(1), ID(2)], 'A', null, 'https://store-images.s-microsoft.com/t', { id: ID(2), bytes: 5, blocked: false }, null, false]);
  assert.throws(() => clean({ id: '../x', title: 'A' }), /Unknown game/);
  const steam = new SteamLibrary({ dataDir: '/nowhere', env: {} });
  assert.deepEqual([steam.available, steam.saved(ID(1))], [false, null]);
});

test('steam pictures: what is missing is fetched later, broken replies are not kept, chosen pictures stay', { skip: process.platform !== 'linux' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-')), dataDir = path.join(home, 'data'), config = path.join(home, '.steam/steam/userdata/7/config');
  for (const dir of [path.join(dataDir, 'bin'), path.join(dataDir, 'steam', ID(1)), path.join(config, 'grid')]) fs.mkdirSync(dir, { recursive: true });
  const launcher = path.join(dataDir, 'bin/passdeck');
  fs.writeFileSync(launcher, ''); fs.writeFileSync(path.join(home, '.steam/steam.pipe'), '');
  const text = (k, v) => `\x01${k}\0${v}\0`;
  fs.writeFileSync(path.join(config, 'shortcuts.vdf'), Buffer.from(`\0shortcuts\0\x000\0\x02appid\0\x05\0\0\x80${text('Exe', 'hrun')}${text('LaunchOptions', `${launcher} --play=${ID(1)}`)}\x08\x08\x08`, 'latin1'));
  const url = 'https://store-images.s-microsoft.com/';
  fs.writeFileSync(path.join(dataDir, 'steam', ID(1), 'game.json'), JSON.stringify({ id: ID(1), title: 'A', poster: `${url}poster`, tile: `${url}tile`, hero: `${url}hero` }));
  fs.writeFileSync(path.join(config, 'grid/2147483653_hero.png'), 'mine');
  const jpg = Buffer.from([0xff, 0xd8, 0xff, 1]);
  let online = false;
  // The poster always comes back as an error page, so the cover has to come from the square picture.
  const fetchFn = async (u) => { if (!online) throw new Error('offline'); return { ok: true, arrayBuffer: async () => (u.includes('/poster') || u.endsWith('png') ? Buffer.from('<html>') : jpg) }; };
  const steam = new SteamLibrary({ dataDir, env: { HOME: home, PATH: process.env.PATH }, fetchFn });
  assert.deepEqual(await steam.refresh(), [ID(1)]);
  await steam.repair();
  assert.deepEqual(fs.readdirSync(path.join(config, 'grid')), ['2147483653_hero.png']);
  online = true;
  await steam.repair();
  assert.deepEqual(fs.readdirSync(path.join(config, 'grid')).sort(), ['2147483653.jpg', '2147483653_hero.png', '2147483653p.jpg']);
  assert.equal(fs.readFileSync(path.join(config, 'grid/2147483653_hero.png'), 'utf8'), 'mine');
  assert.equal(fs.existsSync(path.join(dataDir, 'steam', ID(1), 'icon.png')), false);
});

// ---------------------------------------------------------------- system

test('browsers: only ones the engine accepts, best first', () => {
  const text = 'user org.mozilla.firefox x86_64 stable\nsystem com.valvesoftware.Steam x86_64 stable\nsystem org.chromium.Chromium x86_64 stable\n';
  assert.deepEqual(parseBrowsers(text).map((b) => b.key), ['flatpak:system:org.chromium.Chromium:x86_64:stable', 'flatpak:user:org.mozilla.firefox:x86_64:stable']);
});

test('drives: writable Linux file systems under /run/media only', () => {
  const text = ['/dev/a / ext4 rw 0 0', '/dev/b /run/media/deck/My\\040Card ext4 rw,noatime 0 0', '/dev/c /run/media/deck/USB exfat rw 0 0', '/dev/d /run/media/deck/RO ext4 ro 0 0'].join('\n');
  assert.deepEqual(parseMounts(text).map((m) => m.dir), ['/run/media/deck/My Card']);
});

test('keyboard: asks the running Steam through its pipe, and never waits for one', { skip: process.platform !== 'linux' }, () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-'));
  fs.mkdirSync(path.join(home, '.steam'));
  const pipe = path.join(home, '.steam/steam.pipe');
  const rect = { x: 1.6, y: "2'; x", width: 1e9, height: 4 };
  assert.equal(steamKeyboard(rect, { HOME: home, SteamGameId: '17' }), false, 'no pipe');
  require('node:child_process').execFileSync('mkfifo', [pipe]);
  assert.equal(steamKeyboard(rect, { HOME: home, SteamGameId: '17' }), false, 'nobody listens');
  const reader = fs.openSync(pipe, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  assert.equal(steamKeyboard(rect, { HOME: home }), false, 'not started by Steam');
  assert.equal(steamKeyboard(rect, { HOME: home, SteamGameId: '17' }), true);
  const buffer = Buffer.alloc(500);
  assert.equal(buffer.toString('utf8', 0, fs.readSync(reader, buffer)), "'steam' 'steam://open/keyboard?XPosition=2&YPosition=0&Width=100000&Height=4&Mode=0'\n");
  steamKeyboard({ mode: 2 }, { HOME: home, SteamGameId: '17' });
  steamKeyboard({ mode: '3; x' }, { HOME: home, SteamGameId: '17' });
  assert.deepEqual(buffer.toString('utf8', 0, fs.readSync(reader, buffer)).match(/Mode=.*/g), ["Mode=2'", "Mode=0'"]);
});

test('way out of a game: only View + Menu held together, once per hold', async (t) => {
  // An Xbox controller has 11 buttons, a Steam Deck's own has more in between; the numbers must follow.
  assert.deepEqual(buttonNumbers('7cdb000000000000 0 0 0 0\n'), [6, 7]);
  assert.deepEqual(buttonNumbers('7fff000000000000 0 0 0 0'), [10, 11]);
  assert.deepEqual([buttonNumbers('0'), buttonNumbers('10000 0 0 0 0')], [null, null]);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-'));
  fs.mkdirSync(path.join(root, 'js0/device/capabilities'), { recursive: true });
  fs.writeFileSync(path.join(root, 'js0/device/capabilities/key'), '7cdb000000000000 0 0 0 0');
  const input = path.join(root, 'input');
  fs.mkdirSync(input);
  fs.writeFileSync(path.join(input, 'js0'), '');
  const press = (number, value, type = 1) => { const b = Buffer.alloc(8); b.writeInt16LE(value, 4); b[6] = type; b[7] = number; fs.appendFileSync(path.join(input, 'js0'), b); };
  let held = 0;
  const watch = new PadWatch({ onHold: () => { held += 1; }, input, sys: root });
  t.after(() => watch.stop());
  watch.start();
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  press(6, 1); press(7, -32767, 2); // View, and a stick that shares Menu's number
  await wait(1300);
  assert.equal(held, 0);
  press(7, 1);
  await wait(2400);
  assert.equal(held, 1);
  press(7, 0); press(7, 1);
  await wait(300); press(6, 0); await wait(1000);
  assert.equal(held, 1, 'let go too early');
});

test('pads: of several virtual controllers, the one in use is read', { skip: process.platform !== 'linux' }, async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-')));
  const [sys, input, virtual] = ['sys', 'input', 'virtual/'].map((name) => path.join(root, name));
  for (const folder of [sys, input, virtual]) fs.mkdirSync(folder);
  const files = {};
  const plug = (name) => {
    const device = path.join(virtual, name, 'device');
    fs.mkdirSync(path.join(device, 'capabilities'), { recursive: true });
    fs.mkdirSync(path.join(device, 'id'));
    for (const [file, text] of [['capabilities/key', '7cdb000000000000 0 0 0 0'], ['capabilities/abs', '3003f'], ['id/vendor', '28de'], ['id/product', '11ff']]) fs.writeFileSync(path.join(device, file), text);
    execFileSync('mkfifo', [path.join(input, name)]);
    files[name] = fs.openSync(path.join(input, name), 'r+');
    fs.symlinkSync(path.join(virtual, name), path.join(sys, name));
  };
  const unplug = (name) => { fs.closeSync(files[name]); for (const folder of [sys, input]) fs.rmSync(path.join(folder, name)); };
  const press = (name, number, value, type = 1) => { const b = Buffer.alloc(8); b.writeInt16LE(value, 4); b[6] = type; b[7] = number; fs.writeSync(files[name], b); };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const seen = [];
  const on = () => { const now = seen.at(-1); return now && now.buttons.flatMap((v, i) => (v > 0.5 ? [i] : [])); };
  const reader = new PadReader({ onState: (state) => seen.push(state), input, sys, virtual });
  t.after(() => reader.stop());

  plug('js0');
  reader.start();
  press('js0', 0, 1);
  await wait(300);
  assert.deepEqual(seen, [], 'Chromium hears a single one by itself');
  plug('js1');
  await wait(1300);
  press('js0', 0, 0); press('js0', 5, -32767, 0x82); press('js0', 7, 1);
  await wait(200);
  assert.deepEqual(on(), [9], 'Menu on the first one');
  assert.deepEqual([seen.at(-1).buttons.length, seen.at(-1).ids], [17, ['28de:11ff']]);
  press('js0', 7, 0); press('js1', 7, -32767, 2); press('js1', 5, 32767, 2); press('js1', 0, -32767, 2);
  await wait(200);
  assert.deepEqual([on(), seen.at(-1).axes], [[7, 12], [-1, 0, 0, 0]], 'the second one: RT, D-pad up and the left stick');
  unplug('js1');
  await wait(100);
  assert.deepEqual([on(), seen.at(-1).axes], [[], [0, 0, 0, 0]], 'nothing stays pressed');
  press('js0', 1, 1);
  await wait(200);
  assert.deepEqual(on(), [1], 'the one that is left still counts');
  unplug('js0');
  await wait(1300);
  assert.equal(seen.at(-1), null);
});

test('settings: unknown keys are ignored and a broken file is not fatal', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-')), 'settings.json');
  const s = new Settings(file);
  s.set({ market: 'GB', nonsense: 1 });
  assert.deepEqual([new Settings(file).get('market'), 'nonsense' in new Settings(file).data], ['GB', false]);
  fs.writeFileSync(file, '{');
  assert.equal(new Settings(file).get('market'), null);
});

test('cloud: only Xbox and its sign-in pages, always over https', () => {
  for (const url of ['https://www.xbox.com/play', 'https://play.xbox.com/', 'https://login.live.com/x', 'https://accounts.google.com/o', 'https://appleid.apple.com/auth']) assert.ok(hostAllowed(url), url);
  for (const url of ['http://www.xbox.com/', 'https://xbox.com.evil.example/', 'https://evilxbox.com/', 'https://mail.google.com/', 'file:///etc/passwd', 'nonsense']) assert.ok(!hostAllowed(url), url);
  assert.equal(launchUrl('9NP1P1WFS0LB', 'Halo® Infinité: X', 'en-us'), 'https://www.xbox.com/en-us/play/launch/halo-infinite-x/9NP1P1WFS0LB');
  assert.throws(() => launchUrl('../../x', 'X', 'en-us'));
  assert.equal(storeUrl('BX3M8L83BBRW', 'Cyberpunk 2077', 'en-us'), 'https://www.xbox.com/en-us/games/store/cyberpunk-2077/BX3M8L83BBRW');
});

// ---------------------------------------------------------------- engine

test('frames: survive any split', () => {
  const seen = [];
  const bytes = Buffer.concat([encodeFrame({ a: 'é' }), encodeFrame({ b: 2 })]);
  const reader = new FrameReader((f) => seen.push(f));
  for (const b of bytes) reader.push(Buffer.from([b]));
  assert.deepEqual(seen, [{ a: 'é' }, { b: 2 }]);
  assert.throws(() => new FrameReader(() => {}).push(Buffer.from([255, 255, 255, 255])), /Bad frame/);
});

test('steam session: passed on only when valid', () => {
  assert.equal(steamContext({}), null);
  assert.equal(steamContext({ SteamGameId: '0' }), null);
  assert.deepEqual(steamContext({ SteamGameId: '17', SteamAppId: '', STEAM_COMPAT_APP_ID: 'x', LD_PRELOAD: 'bad', NEXUS_STEAM_OVERLAY_FILTERED: '1' }), { environment: { SteamGameId: '17' }, overlayFiltered: true });
  assert.ok(!('LD_PRELOAD' in coreEnv({ LD_PRELOAD: 'x', HOME: '/h' }, 'US')));
  assert.equal(profilePath({ HOME: '/nowhere' }), '/nowhere/.local/share/nexus/profile');
});

function fake(env = {}) {
  return new Engine({ command: [process.execPath, path.join(__dirname, '..', 'dev', 'fake-engine.js')], profile: '/x', env: { ...process.env, FAKE_SPEED: '30', ...env } });
}
const until = (engine, ok) => new Promise((resolve) => {
  const look = (snap) => { if (ok(snap)) { engine.off('snapshot', look); resolve(snap); } };
  engine.on('snapshot', look);
  if (engine.snapshot) look(engine.snapshot);
});

test('engine: install, play, read the save warning, play again, shut down', async () => {
  const e = fake({ FAKE_PLAY_MS: '100' });
  await e.start();
  const id = ID(7);
  const plan = await e.request('install-plan', id);
  await e.request('start-install', { productId: id, selectedContentId: plan.choices[0].contentId, selectionMarket: 'US', libraryId: pickLibrary(plan, plan.choices[0].installBytes).id });
  assert.equal(e.snapshot.downloads.length ? e.snapshot.downloads[0].libraryId : 'sd-1', 'sd-1');
  const [game] = (await until(e, (s) => s.games.length)).games;
  await e.request('launch-game', game.id, steamContext({ SteamGameId: '17' }));
  const op = (await until(e, (s) => s.gameOperation && s.gameOperation.status === 'complete')).gameOperation;
  await assert.rejects(e.request('launch-game', game.id), /cloud-save warning/);
  await e.request('acknowledge-cloud-warning', op.id, op.cloudSaveWarning);
  await e.request('launch-game', game.id);
  await e.stop();
  assert.equal(e.status, 'stopped');
});

test('engine: a download shows no size, then progress; it pauses, and what a restart left can be resumed', async (t) => {
  const e = fake({ FAKE_SPEED: '5', FAKE_UNFINISHED: ID(6) });
  t.after(() => e.stop()); // also when a check fails, or the run would never end
  await e.start();
  const [left] = e.snapshot.downloads;
  assert.deepEqual([left.status, controlsOf(left).join(), progressOf(left)], ['paused', 'resume', null]);
  await e.request('resume-download', left.id);
  const seen = await until(e, (s) => s.downloads[0].phase === 'metadata');
  assert.equal(progressOf(seen.downloads[0]), null);
  await assert.rejects(e.request('pause-download', left.id), /cannot change state now/);
  const [d] = (await until(e, (s) => s.downloads[0].phase === 'downloading')).downloads;
  assert.ok(progressOf(d) > 0.3 && progressOf(d) < 1);
  await e.request('pause-download', left.id);
  assert.equal(controlsOf((await until(e, (s) => s.downloads[0].status === 'paused')).downloads[0]).join(), 'resume,cancel');
});

test('engine: stops cleanly during a download, and a crash rejects what was waiting', async () => {
  const e = fake({ FAKE_SPEED: '0.01' });
  await e.start();
  await e.request('start-install', { productId: ID(8), libraryId: 'default' });
  await e.stop();
  assert.equal(e.status, 'stopped');
  const c = fake();
  await c.start();
  c.child.kill('SIGKILL');
  await assert.rejects(c.request('get-snapshot'), { code: 'ENGINE_EXITED' });
  assert.equal(c.status, 'failed');
});

test('engine: a missing program is reported, not thrown away', async () => {
  const e = new Engine({ command: [path.join(__dirname, 'no-such-file')], profile: '/x', env: {} });
  await assert.rejects(e.start(), { code: 'ENGINE_MISSING' });
  assert.equal(e.status, 'failed');
});

// ---------------------------------------------------------------- the pieces agree with each other

test('every call the interface makes is allowed by the preload and answered by the app', () => {
  const allowed = new Set([...read('app/preload.js').match(/new Set\(\[([\s\S]*?)\]\)/)[1].matchAll(/'([\w-]+)'/g)].map((m) => m[1]));
  const block = read('app/main.js').match(/const calls = \{([\s\S]*?)\n\};/)[1];
  const answered = new Set([...block.matchAll(/^ {2}'?([\w-]+)'?: /gm)].map((m) => m[1]));
  assert.deepEqual([...allowed].sort(), [...answered].sort());
  const ui = read('app/ui/app.js') + read('app/ui/pages.js');
  // Direct calls, plus the setup page's ['job-name', 'Label'] buttons, which are always hyphenated.
  const used = [...ui.matchAll(/\bcall\('([\w-]+)'/g), ...ui.matchAll(/\['([a-z]+(?:-[a-z]+)+)', '[A-Z]/g)].map((m) => m[1]);
  assert.deepEqual([...new Set(used)].sort(), [...allowed].sort());
});

test('every button on a page has something to do', () => {
  const acts = read('app/ui/app.js').match(/const acts = \{([\s\S]*?)\n\};/)[1];
  const names = new Set([...acts.matchAll(/^ {2}'?([\w-]+)'?(?::|,$)/gm)].map((m) => m[1]));
  for (const [, name] of read('app/ui/pages.js').matchAll(/data-act="([\w-]+)"/g)) assert.ok(names.has(name), name);
});
