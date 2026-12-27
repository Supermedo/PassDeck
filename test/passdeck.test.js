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
const { signIn, signOut, unconfirmed } = require('../app/lib/account');
const { SteamLibrary, playArgument, clean } = require('../app/lib/steam');
const { PadWatch, PadReader, buttonNumbers } = require('../app/lib/pads');
const { readQualities, readPieces, choose } = require('../app/ui/trailer');
const { decide, startable, pickLibrary, progressOf, controlsOf } = require('../app/lib/route');
const { parseBrowsers, parseMounts, steamKeyboard } = require('../app/lib/system');
const { Settings } = require('../app/lib/settings');
const { isStaged, removeStaged, keepSavesHere, sweepViews } = require('../app/lib/staged');
const { directWay, withWay, setWay } = require('../app/lib/picture');
const { Updater, isInstalled, readRelease, newer, plain } = require('../app/lib/update');
const { Originals, RELEASE } = require('../app/lib/originals');
// cloud.js only needs Electron once a window exists.
const load = Module._load;
Module._load = (name, ...rest) => (name === 'electron' ? {} : load(name, ...rest));
const { launchUrl, storeUrl, hostAllowed } = require('../app/lib/cloud');
Module._load = load;

const FILES = 'https://github.com/Supermedo/PassDeck/releases/download/';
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
  ['downloaded, but the engine cannot start it', both, { games: [{ storeId: 'B', installState: 'staged' }] }, 'cloud', ['remove']],
  ['the same without a cloud version', { ids: ['B'], cloud: null, pc: { id: 'B' } }, { games: [{ storeId: 'B', installState: 'staged' }] }, 'none', ['remove']],
  ['downloaded, and this engine can start it', both, { games: [{ storeId: 'B', installState: 'staged', launchAvailable: true }] }, 'play', ['cloud', 'remove']],
  ['original Xbox game', { ids: ['A'], cloud: { id: 'A' }, pc: null, original: true }, {}, 'cloud', []],
  ['original Xbox game, not in the cloud', { ids: ['A'], cloud: null, pc: null, original: true }, {}, 'none', []],
  ['original Xbox game with a PC version', { ids: ['A'], cloud: { id: 'A' }, pc: null, original: true, emulated: { id: 'A' } }, { originals: { available: true } }, 'cloud', ['originals']],
  ['the same, not in the cloud', { ids: ['A'], cloud: null, pc: null, original: true, emulated: { id: 'A' } }, { originals: { available: true } }, 'originals', []],
  ['the same, where PassDeck cannot add the engine', { ids: ['A'], cloud: null, pc: null, original: true, emulated: { id: 'A' } }, { originals: { available: false } }, 'none', []],
  ['the same, with downloads turned off', { ids: ['A'], cloud: null, pc: null, original: true, emulated: { id: 'A' } }, { originals: { available: true }, downloadsEnabled: false }, 'none', []],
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

test('main button: downloads turned off is not the same as cloud only', () => {
  assert.match(decide(both, state({ downloadsEnabled: false })).note, /turn on PC game downloads/);
  assert.equal(decide({ ...both, pc: null }, state({})).note, 'Cloud only');
});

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

test('catalog: original Xbox games are recognised by their package and not offered as a download', async () => {
  const both = { availablePlatforms: ['PC', 'XCloud'], xCloudIsStreamable: true };
  const products = Object.fromEntries([
    raw(1, 'Morrowind', { ...both, pcDownloadSizeInBytes: 748984, consoleDownloadSizeInBytes: 1654775808 }),
    raw(2, 'Launcher stub', { ...both, pcDownloadSizeInBytes: 10612736, consoleDownloadSizeInBytes: 5e10 }),
    raw(3, 'Usual game', { ...both, pcDownloadSizeInBytes: 4e10, consoleDownloadSizeInBytes: 5e10 })].map((p) => [p.StoreId, p]));
  const families = { [ID(1)]: 'Xbox360BackwardCompatibil.MorrowindGAMGOTYNAGAMGOT_ksqcvrsvwz2jp', [ID(2)]: 'Publisher.Stub_1' };
  let full = [], broken = false;
  const fetchFn = async (url, { body }) => {
    const ids = JSON.parse(body).Products;
    if (url.includes('hydration=PCHome')) { full = ids; if (broken) throw new Error('offline'); return { ok: true, json: async () => ({ Products: Object.fromEntries(ids.map((id) => [id, { PackageFamilyName: families[id] }])) }) }; }
    return { ok: true, json: async () => ({ Products: products }) };
  };
  const ask = () => new Catalog({ file: '/nowhere', fetchFn }).products([ID(1), ID(2), ID(3)], q);
  const games = await ask();
  assert.deepEqual(full, [ID(1), ID(2)], 'only the doubtful ones are looked up');
  assert.deepEqual(games.map((g) => [!!g.original, !!g.pc, !!g.cloud]), [[true, false, true], [false, true, true], [false, true, true]]);
  assert.equal('consoleBytes' in games[0], false);
  assert.deepEqual(games.map((g) => g.emulated), [{ id: ID(1), bytes: 0 }, undefined, undefined], 'its PC version is kept apart');
  assert.equal(combine([{ productId: ID(1), title: 'Morrowind', installability: 'supported' }], games)[0].pc, null, 'nor when it is owned');
  assert.deepEqual(combine([{ productId: ID(1), title: 'Morrowind', installability: 'supported' }], games)[0].emulated, { id: ID(1), bytes: 0 });
  assert.equal(combine([{ productId: ID(1), title: 'Morrowind', installability: 'unsupported' }], games)[0].emulated, null, 'the engine has the last word');
  broken = true;
  assert.equal((await ask()).length, 3, 'without the extra answer the list still loads');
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
  let asked = 0;
  await assert.rejects(readOwned(async () => { asked++; throw Object.assign(new Error('not verified'), { code: 'LIBRARY_UNAVAILABLE' }); }, async () => {}), /not verified/);
  assert.equal(asked, 2, 'Microsoft may only have been slow');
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

test('engine: signing in again keeps the account, signing out names it', async () => {
  const e = fake({ FAKE_REFUSED: '1', FAKE_PLAYER: 'Gamer' });
  await e.start();
  const plan = () => e.request('install-plan', ID(7));
  await assert.rejects(plan(), (error) => unconfirmed(error) && e.snapshot.auth.stored === true, 'signed in, but nothing can be installed');
  await assert.rejects(e.request('login'), /account changed/);
  await signIn(e);
  assert.equal((await plan()).rootProductId, ID(7));
  await assert.rejects(e.request('logout'), /Confirm sign-out/);
  await signOut(e);
  await signOut(e); // again: nothing to do
  const stored = async () => (await e.request('account-refresh')).stored;
  assert.equal(await stored(), false);
  await signIn(e);
  assert.equal(await stored(), true);
  await e.stop();
  const other = fake({ FAKE_PLAYER: 'Gamer' });
  await other.start();
  await signOut(other); // both the owner of the games and the Xbox player
  assert.deepEqual(await other.request('account-refresh'), { stored: false, username: null, running: false, note: null });
  await other.stop();
});

test('store and setup pages: they say when Microsoft wants another sign-in', () => {
  const page = (engine, name, more = {}) => {
    const context = require('node:vm').createContext({ Route: require('../app/lib/route'), Intl, icon: () => '', withKeys: (t) => t });
    require('node:vm').runInContext(`${read('app/ui/pages.js')}\n;globalThis.ui = { App, pages, index };`, context);
    const { App, pages, index } = context.ui;
    App.S = { engine: { status: 'ready', backend: 'ready', browserReady: true, runtime: '10-1', signedIn: true, account: 'p', ...engine }, downloadsEnabled: true, games: [], downloads: [], steam: { games: [] }, ...more };
    index();
    return pages[name]();
  };
  assert.match(page({}, 'setup'), /Browse downloadable games/);
  assert.match(page({ again: true }, 'setup'), /data-act="sign-in"[\s\S]*Microsoft did not confirm[\s\S]*Sign in again/);
  assert.match(page({ again: true, signingIn: true }, 'setup'), /data-arg="sign-in-cancel"/);
  assert.doesNotMatch(page({}, 'mine'), /data-key="setup"/);
  assert.match(page({ again: true }, 'mine'), /data-key="setup"[\s\S]*Sign in again/);
});

test('engine: a game it can only download is neither started nor deleted by it, so PassDeck deletes it', async (t) => {
  const games = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-games-')));
  const make = (name, ...more) => { fs.mkdirSync(path.join(games, name, '.nexus-msixvc2'), { recursive: true }); for (const f of more) fs.writeFileSync(path.join(games, name, f), 'x'); };
  make(`game-${ID(5)}`, 'game.bin');
  make('another-game', 'keep.bin');
  const e = fake({ FAKE_GAMES: games, FAKE_INSTALLED: `${ID(4)},${ID(5)}`, FAKE_STAGED: ID(5) });
  t.after(async () => { await e.stop(); fs.rmSync(games, { recursive: true, force: true }); });
  await e.start();
  const [ready, stuck] = e.snapshot.games, rooms = e.snapshot.gameLibraries.locations, request = (...args) => e.request(...args);
  assert.deepEqual([isStaged(ready), isStaged(stuck)], [false, true]);
  await assert.rejects(e.request('launch-game', stuck.id), /cannot be launched yet/);
  await assert.rejects(e.request('game-removal-preview', stuck.id), /Finish the interrupted/);
  for (const wrong of [{ ...stuck, path: games }, { ...stuck, path: path.join(games, 'another-game', '.nexus-msixvc2') }, { ...stuck, path: path.join(games, 'missing') }, { ...stuck, path: 'another-game' }, { ...ready, path: stuck.path }]) {
    await assert.rejects(removeStaged(request, wrong, rooms), /nothing was deleted/);
  }
  assert.equal(e.snapshot.games.length, 2);
  await removeStaged(request, stuck, rooms);
  assert.deepEqual([fs.readdirSync(games), (await until(e, (s) => s.games.length === 1)).games[0].id], [['another-game'], ready.id]);
});

test('engine: one that can start original Xbox games starts them, and PassDeck still deletes them', async (t) => {
  const games = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-games-')));
  fs.mkdirSync(path.join(games, `game-${ID(5)}`, '.nexus-msixvc2'), { recursive: true });
  const e = fake({ FAKE_GAMES: games, FAKE_INSTALLED: ID(5), FAKE_STAGED: ID(5), FAKE_STARTS: '1', FAKE_SAVED: '1' });
  t.after(async () => { await e.stop(); fs.rmSync(games, { recursive: true, force: true }); });
  await e.start();
  const [game] = e.snapshot.games;
  assert.deepEqual([isStaged(game), startable(game)], [true, true]);
  const asked = [], request = (...args) => { asked.push(args[0]); return e.request(...args); };
  await keepSavesHere(request, game);
  const again = (await until(e, (s) => s.games[0].cloudSavesDisabled === true)).games[0];
  await keepSavesHere(request, again); await keepSavesHere(request, { ...again, installState: 'ready', cloudSavesDisabled: undefined });
  assert.deepEqual(asked, ['update-game']); // once, and never for another kind of game
  await e.request('launch-game', game.id);
  await until(e, (s) => s.gameOperation && s.gameOperation.status === 'running');
  await e.request('cancel-game');
  await until(e, (s) => !s.gameOperation || s.gameOperation.status !== 'running');
  await removeStaged((...args) => e.request(...args), game, e.snapshot.gameLibraries.locations);
  assert.deepEqual(fs.readdirSync(games), []);
});

test('engine: a game gets the direct picture path that Steam gave PassDeck, and keeps its own start settings', async (t) => {
  const steam = { ENABLE_GAMESCOPE_WSI: '1', GAMESCOPE_WAYLAND_DISPLAY: 'gamescope-0', XDG_RUNTIME_DIR: '/run/user/1000' };
  const there = (file) => file === '/run/user/1000/gamescope-0', way = 'ENABLE_GAMESCOPE_WSI=1 GAMESCOPE_WAYLAND_DISPLAY=gamescope-0 ';
  assert.equal(directWay(steam, there), way);
  for (const other of [{}, { ...steam, ENABLE_GAMESCOPE_WSI: '0' }, { ...steam, GAMESCOPE_WAYLAND_DISPLAY: undefined }, { ...steam, GAMESCOPE_WAYLAND_DISPLAY: 'x y' }, { ...steam, GAMESCOPE_WAYLAND_DISPLAY: '/run/other/socket' }, { ...steam, GAMESCOPE_WAYLAND_DISPLAY: 'gamescope-1' }, { ...steam, XDG_RUNTIME_DIR: '' }]) assert.equal(directWay(other, there), '');
  for (const own of ['', 'A=1 %command%', 'mangohud %command% -novid']) { // on twice, on another screen, and off again
    const on = withWay(own, way);
    assert.equal(on, way + (own || '%command%'));
    assert.equal(withWay(on, way), on);
    assert.equal(withWay(on, way.replace('-0', '-1')), on.replace('gamescope-0', 'gamescope-1'));
    assert.equal(withWay(on, ''), own);
  }
  for (const own of ['DISABLE_GAMESCOPE_WSI=1 %command%', 'A=1 ENABLE_GAMESCOPE_WSI=0 %command%', '%command%']) assert.equal(withWay(own, ''), own);
  assert.equal(withWay('DISABLE_GAMESCOPE_WSI=1 %command%', way), 'DISABLE_GAMESCOPE_WSI=1 %command%');

  const e = fake({ FAKE_INSTALLED: `${ID(4)},${ID(5)}`, FAKE_STAGED: ID(5), FAKE_STARTS: '1' });
  t.after(() => e.stop());
  await e.start();
  const asked = [], request = (...args) => { asked.push(args); return e.request(...args); };
  const [game, original] = e.snapshot.games;
  assert.equal(await setWay(request, { ...game, launchTools: { mangoHud: true } }, way), true);
  assert.deepEqual(asked, [['update-game', game.id, { launchTools: { mangoHud: true, launchOptions: `${way}%command%` } }]]);
  const set = (await until(e, (s) => s.games[0].launchTools)).games[0];
  assert.deepEqual([await setWay(request, set, way), await setWay(request, original, way), await setWay(request, undefined, way), await setWay(request, game, '')], [false, false, false, false]);
  assert.equal(asked.length, 1); // nothing to change, so nothing asked
  assert.equal(await setWay(async () => { throw new Error('busy'); }, game, way), false); // the game starts all the same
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

test('original Xbox games: unpacked programs are deleted, unless their game still runs', { skip: process.platform !== 'linux' }, async (t) => {
  const games = fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-games-')), tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-tmp-'));
  const { spawn } = require('node:child_process');
  t.after(() => { for (const dir of [games, tmp]) fs.rmSync(dir, { recursive: true, force: true }); });
  const view = (dir, name, lock = true) => { fs.mkdirSync(path.join(dir, name, 'sub'), { recursive: true }); fs.writeFileSync(path.join(dir, name, 'sub/Emu.exe'), 'x'); fs.symlinkSync(path.join(games, 'Morrowind'), path.join(dir, name, 'data')); if (lock) fs.writeFileSync(path.join(dir, `${name}.lock`), ''); };
  fs.mkdirSync(path.join(games, 'Morrowind')); fs.writeFileSync(path.join(games, 'Morrowind/game.bin'), 'x');
  view(games, '.xodus-chain-Left1'); view(games, '.xodus-chain-Runs2'); view(games, '.xodus-chain-NoLock3', false); view(games, '.xodus-other-Keep4'); view(tmp, 'xodus-chain-Left5');
  fs.symlinkSync(path.join(games, 'Morrowind'), path.join(games, '.xodus-chain-Link6')); fs.writeFileSync(path.join(games, '.xodus-chain-Link6.lock'), '');
  const game = spawn('flock', [path.join(games, '.xodus-chain-Runs2.lock'), 'sh', '-c', 'echo runs; read _'], { stdio: ['pipe', 'pipe', 'inherit'] });
  await new Promise((resolve) => game.stdout.once('data', resolve));
  const libraries = [{ path: games }, { path: 'relative' }, { path: path.join(games, 'missing') }, {}];
  assert.equal(await sweepViews(libraries, [tmp]), 1);
  const rest = ['.xodus-chain-Link6', '.xodus-chain-Link6.lock', '.xodus-chain-NoLock3', '.xodus-chain-Runs2', '.xodus-chain-Runs2.lock', '.xodus-other-Keep4', '.xodus-other-Keep4.lock', 'Morrowind'];
  assert.deepEqual([fs.readdirSync(games).sort(), fs.readdirSync(tmp)], [rest, []]);
  const ended = new Promise((resolve) => game.once('close', resolve));
  game.stdin.end(); await ended;
  assert.equal(await sweepViews(libraries, [tmp]), 0);
  assert.deepEqual([fs.readdirSync(games).sort(), fs.readdirSync(path.join(games, 'Morrowind'))], [rest.filter((n) => !n.includes('Runs2')), ['game.bin']]);
});

test('original Xbox games: their engine is checked, put in place, renewed and taken off again', { skip: process.platform !== 'linux' }, async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-originals-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const pack = (version, programs = ['nexus', 'xodus-cli-stage']) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-pack-'));
    fs.mkdirSync(path.join(dir, 'usr/bin'), { recursive: true });
    for (const p of programs) fs.writeFileSync(path.join(dir, 'usr/bin', p), version, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, 'version'), `${version}\n`);
    const bytes = execFileSync('tar', ['-C', dir, '-czf', '-', 'version', 'usr']);
    fs.rmSync(dir, { recursive: true });
    return { bytes, release: { version, url: `${FILES}engine-${version}/x.tar.gz`, size: bytes.length, sha256: require('node:crypto').createHash('sha256').update(bytes).digest('hex') } };
  };
  const make = ({ bytes, release: r }, extra = {}) => new Originals({ dataDir, supported: true, release: r, fetchFn: async () => new Response(bytes), ...extra });
  const one = pack('0.6.4-1'), seen = [];
  const o = make(one, { onChange: () => seen.push(o.view().percent) });
  assert.deepEqual([o.image, o.outdated, o.view().on, o.settle()], [null, false, false, false]);
  await o.get();
  assert.deepEqual([o.image, seen[0], seen.includes(100), seen.at(-1)], [null, 0, true, null]); // nothing changes until no engine runs
  assert.equal(o.settle(), true);
  assert.deepEqual([o.image, o.outdated, o.view().on, fs.statSync(o.image).mode & 0o111, fs.readdirSync(dataDir)], [path.join(dataDir, 'engine-original/usr/bin/nexus'), false, true, 0o111, ['engine-original']]);

  const damaged = make({ ...one, bytes: Buffer.concat([one.bytes.subarray(1), Buffer.from('x')]) });
  await assert.rejects(damaged.get(), /damaged/);
  await assert.rejects(make(one, { fetchFn: async () => { throw new TypeError('fetch failed'); } }).get(), /could not be reached/);
  await assert.rejects(make(pack('0.6.4-3', ['nexus'])).get(), /does not hold/);
  await assert.rejects(make(one, { supported: false }).get(), /not set up by its installer/);
  assert.deepEqual([fs.readdirSync(dataDir), o.image !== null, damaged.view().busy], [['engine-original'], true, false]); // the one in use stays

  const two = make(pack('0.6.4-2'));
  assert.equal(two.outdated, true);
  await two.get(); two.settle();
  assert.deepEqual([two.outdated, fs.readFileSync(two.image, 'utf8')], [false, '0.6.4-2']);
  two.remove();
  assert.deepEqual([two.image, fs.readdirSync(dataDir)], [null, []]);
});

test('original Xbox games: the engine comes from this project, at a fixed version', () => {
  assert.equal(RELEASE.url, `${FILES}engine-${RELEASE.version}/passdeck-engine-${RELEASE.version}.tar.gz`);
  assert.match(RELEASE.sha256, /^[0-9a-f]{64}$/);
  assert.ok(RELEASE.size > 1e6);
});

// ---------------------------------------------------------------- PassDeck's own updates

const release = (version, extra = {}, asset = {}) => ({ tag_name: `v${version}`, body: '## New\n- **Faster** [start](https://x.y)', assets: [
  { name: `passdeck-${version}.tar.gz`, size: 9, digest: `sha256:${'a'.repeat(64)}`, browser_download_url: `${FILES}v${version}/passdeck-${version}.tar.gz`, ...asset }], ...extra });

test('updates: the installed copy knows itself, also when the home folder is a link as on Bazzite', (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-home-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const place = (home) => path.join(root, home, 'player/passdeck');
  for (const folder of ['app', 'bin', 'other']) fs.mkdirSync(path.join(place('var-home'), folder), { recursive: true });
  fs.symlinkSync(path.join(root, 'var-home'), path.join(root, 'home'), 'junction');
  const running = path.join(place('var-home'), 'app'); // Node gives this folder without links
  assert.equal(isInstalled(running, place('home')), false); // the start script is missing
  fs.writeFileSync(path.join(place('var-home'), 'bin/passdeck'), '');
  assert.deepEqual([isInstalled(running, place('home')), isInstalled(running, place('var-home'))], [true, true]);
  assert.deepEqual([isInstalled(path.join(place('var-home'), 'other'), place('home')), isInstalled(running, path.join(root, 'nowhere'))], [false, false]);
});

test('updates: only a later version counts', () => {
  for (const [a, b, want] of [['0.5.1', '0.5.0', true], ['0.10.0', '0.9.9', true], ['1.0.0', '0.99.0', true], ['0.5.0', '0.5.0', false], ['0.4.9', '0.5.0', false], ['0.5', '0.4.0', false], ['0.6.0-beta', '0.5.0', false], [undefined, '0.5.0', false]]) assert.equal(newer(a, b), want, `${a} ${b}`);
});

test('updates: a release needs a package of its own version, with a checksum, from this project', () => {
  const good = readRelease(release('0.5.1'));
  assert.deepEqual([good.version, good.size, good.notes], ['0.5.1', 9, 'New\n• Faster start']);
  for (const bad of [null, {}, { tag_name: 'v0.5.1' }, release('0.5.1', { draft: true }), release('0.5.1', { prerelease: true }), release('0.5.1', { tag_name: 'nightly' }), release('0.5.1', { tag_name: 'v0.5.2' }),
    release('0.5.1', {}, { digest: null }), release('0.5.1', {}, { digest: 'sha256:12' }), release('0.5.1', {}, { size: 1e9 }), release('0.5.1', {}, { size: 0 }),
    release('0.5.1', {}, { browser_download_url: 'https://github.com/someone/else/releases/download/v0.5.1/passdeck-0.5.1.tar.gz' })]) assert.equal(readRelease(bad), null, JSON.stringify(bad));
  assert.equal(plain('a <!-- hidden --> ![shot](x.png)\n\n\n\n`b`'), 'a\n\nb'.replace('a', 'a  '));
});

const updater = (t, reply, extra = {}) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-update-'));
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const seen = [];
  const u = new Updater({ dataDir, current: '0.5.0', supported: true, onChange: () => seen.push(u.state.status), fetchFn: async (url) => { if (reply instanceof Error) throw reply; return reply(url); }, ...extra });
  return { u, dataDir, seen };
};
const json = (body, status = 200) => () => new Response(JSON.stringify(body), { status });

test('updates: finds nothing, asks before downloading when that is wanted, and says why it failed', async (t) => {
  const none = updater(t, json({}, 404));
  await none.u.check({ asked: true });
  assert.equal(none.u.view().status, 'latest');
  const old = updater(t, json(release('0.5.0')));
  await old.u.check();
  assert.equal(old.u.view().status, 'latest');
  const manual = updater(t, json(release('0.5.1')), { automatic: () => false });
  await manual.u.check({ asked: true });
  assert.deepEqual([manual.u.view().status, manual.u.view().version], ['available', '0.5.1']);
  await manual.u.tick();
  assert.deepEqual(manual.seen, ['checking', 'available']); // it does not look by itself
  const busy = updater(t, json({}, 403));
  await assert.rejects(busy.u.check({ asked: true }), /too many questions/);
  assert.equal(busy.u.view().status, 'failed');
  const offline = updater(t, new TypeError('fetch failed'));
  await assert.rejects(offline.u.check(), /could not be reached/);
  assert.equal(offline.u.view().status, 'idle'); // nobody asked, so nothing is shown
});

test('updates: a damaged download is thrown away and changes nothing', async (t) => {
  for (const body of ['123456789', '12', '1234567890123']) {
    const { u, dataDir } = updater(t, (url) => (url.startsWith(FILES) ? new Response(body) : new Response(JSON.stringify(release('0.5.1')))));
    await assert.rejects(u.check({ asked: true }), /damaged/);
    assert.equal(u.view().status, 'failed');
    assert.deepEqual(fs.readdirSync(dataDir), []);
  }
});

test('updates: a version that did not start here is left alone until the next one, or until the player asks', async (t) => {
  const { u, dataDir, seen } = updater(t, json(release('0.5.1')), { automatic: () => true });
  fs.writeFileSync(path.join(dataDir, 'skipped'), '0.5.1\n');
  await u.check();
  assert.deepEqual([u.view().status, u.view().skipped, seen.includes('downloading')], ['idle', '0.5.1', false]);
  fs.writeFileSync(path.join(dataDir, 'skipped'), '0.4.9\n'); // long ago
  assert.equal(u.view().skipped, null);
});

test('updates: never while playing, and not more often than every six hours', async (t) => {
  let asked = 0, playing = true, now = 1e12;
  const { u } = updater(t, () => { asked++; return new Response('{}', { status: 404 }); }, { allowed: () => !playing, now: () => now });
  await u.tick(); assert.equal(asked, 0);
  playing = false;
  await u.tick(); await u.tick(); assert.equal(asked, 1);
  now += 7 * 3600e3;
  await u.tick(); assert.equal(asked, 2);
});

/** A small PassDeck: its "Electron" is a script that follows `plan`, one word per start. */
const install = (t, version = '0.5.0') => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'passdeck-start-')), data = path.join(home, '.local/share/passdeck');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const app = (at, v) => { fs.mkdirSync(path.join(at, 'app'), { recursive: true }); fs.writeFileSync(path.join(at, 'app/package.json'), `{\n  "name": "passdeck",\n  "version": "${v}"\n}\n`); };
  for (const dir of ['bin', 'electron', 'engine']) fs.mkdirSync(path.join(data, dir), { recursive: true });
  app(data, version);
  fs.copyFileSync(path.join(__dirname, '../installer/deck/passdeck.sh'), path.join(data, 'bin/passdeck'));
  fs.chmodSync(path.join(data, 'bin/passdeck'), 0o755);
  fs.writeFileSync(path.join(data, 'electron/electron'), `#!/bin/bash
v=$(sed -n 's/.*"version": "\\(.*\\)".*/\\1/p' "$1/package.json"); echo "$v$([ -e trial ] && echo " trial $(cat trial)")\${2:+ $2}" >>started
word=$(head -n 1 plan); sed -i 1d plan
case "$word" in
  works) rm -rf trial previous ;; closes) ;; crashes) exit 1 ;; hangs) sleep 30 ;;
  restart) rm -rf trial previous; : >restart ;; long) rm -f trial; sleep 30 & trap 'kill $!; echo asked to stop >>started; exit 0' TERM; wait ;;
esac
`, { mode: 0o755 });
  const next = (v) => { app(path.join(data, 'next'), v); fs.copyFileSync(path.join(data, 'bin/passdeck'), path.join(data, 'next/passdeck')); fs.chmodSync(path.join(data, 'next/passdeck'), 0o755); };
  const start = (plan, ...args) => {
    fs.writeFileSync(path.join(data, 'plan'), `${plan.split(' ').join('\n')}\n`); fs.writeFileSync(path.join(data, 'started'), '');
    const { XDG_DATA_HOME, ...env } = process.env;
    require('node:child_process').spawnSync('bash', [path.join(data, 'bin/passdeck'), ...args], { env: { ...env, HOME: home, PASSDECK_PATIENCE: '2' }, timeout: 20000 });
    return fs.readFileSync(path.join(data, 'started'), 'utf8').trim().split('\n');
  };
  const left = () => ['next', 'previous', 'trial', 'restart'].filter((x) => fs.existsSync(path.join(data, x)));
  const read = (name) => { try { return fs.readFileSync(path.join(data, name), 'utf8').trim(); } catch { return null; } };
  return { home, data, next, start, left, read };
};
const linux = { skip: process.platform !== 'linux' };

test('start script: an update goes in at the next start, and PassDeck can ask to start again', linux, (t) => {
  const p = install(t);
  assert.deepEqual(p.start('works', '--play=9N0000000001'), ['0.5.0 --play=9N0000000001']);
  p.next('0.5.1');
  assert.deepEqual(p.start('works', '--play=9N0000000001'), ['0.5.1 trial 1 --play=9N0000000001']);
  assert.deepEqual(p.left(), []);
  p.next('0.5.2');
  fs.renameSync(path.join(p.data, 'next'), path.join(p.data, 'later'));
  fs.appendFileSync(path.join(p.data, 'electron/electron'), 'if [ -d later ]; then mv later next; fi\n'); // it arrives while PassDeck is open
  assert.deepEqual(p.start('restart works', '--play=9N0000000001'), ['0.5.1 --play=9N0000000001', '0.5.2 trial 1']);
  assert.deepEqual(p.left(), []);
});

test('start script: a version that crashes, hangs or never shows itself is taken back', linux, (t) => {
  for (const [plan, want] of [['crashes works', ['0.5.1 trial 1', '0.5.0']], ['hangs works', ['0.5.1 trial 1', '0.5.0']]]) {
    const p = install(t);
    p.next('0.5.1');
    assert.deepEqual(p.start(plan), want);
    assert.deepEqual([p.left(), p.read('skipped')], [[], '0.5.1']);
    assert.deepEqual(p.start('crashes'), ['0.5.0']); // a crash of a version that is known to work changes nothing
  }
  const p = install(t);
  p.next('0.5.1');
  assert.deepEqual(p.start('closes'), ['0.5.1 trial 1']); // closed at once: no verdict yet
  assert.deepEqual(p.start('closes'), ['0.5.1 trial 2']);
  assert.deepEqual(p.start('works'), ['0.5.0']);
});

test('start script: losing power at any step of an update loses nothing', linux, (t) => {
  const at = ['mkdir previous', 'cp -p bin/passdeck previous/passdeck', ': >next/begun', 'mv app previous/app', 'mv next/app app', 'echo 0 >trial', 'mv -f next/passdeck bin/passdeck', 'rm next/begun', 'rmdir next'];
  for (let i = 0; i <= at.length; i++) {
    const p = install(t);
    p.next('0.5.1');
    execFileSync('bash', ['-ec', at.slice(0, i).join('\n') || ':'], { cwd: p.data });
    assert.deepEqual(p.start('works'), ['0.5.1 trial 1'], `after step ${i}`);
    assert.ok(!fs.existsSync(path.join(p.data, 'next/app')) && p.read('bin/passdeck'), `after step ${i}`);
  }
  const back = ['echo 0.5.1 >skipped; echo back >trial', 'rm -rf app', 'mv previous/app app', 'mv -f previous/passdeck bin/passdeck', 'rm -rf previous'];
  for (let i = 1; i <= back.length; i++) {
    const p = install(t, '0.5.1');
    execFileSync('bash', ['-ec', `mkdir -p previous/app; echo '  "version": "0.5.0"' >previous/app/package.json; cp -p bin/passdeck previous/\n${back.slice(0, i).join('\n')}`], { cwd: p.data });
    assert.deepEqual([p.start('works'), p.left(), p.read('skipped')], [['0.5.0'], [], '0.5.1'], `going back, after step ${i}`);
  }
});

test('start script: files stay as they are while another PassDeck is open, and Steam can still end it', linux, async (t) => {
  const p = install(t), { XDG_DATA_HOME, ...env } = process.env;
  fs.writeFileSync(path.join(p.data, 'plan'), 'long\nworks\n');
  const first = require('node:child_process').spawn('bash', [path.join(p.data, 'bin/passdeck')], { env: { ...env, HOME: p.home } });
  for (let i = 0; i < 50 && !p.read('started'); i++) await new Promise((r) => setTimeout(r, 100));
  p.next('0.5.1');
  assert.deepEqual(p.start('works'), ['0.5.0']);
  assert.deepEqual(p.left(), ['next']);
  const ended = new Promise((r) => first.on('exit', (code) => r(code)));
  first.kill('SIGTERM');
  assert.equal(await ended, 0);
  assert.match(p.read('started'), /asked to stop/);
  assert.deepEqual(p.start('works'), ['0.5.1 trial 1']);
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

test('an original Xbox game can only be installed where the engine can start it', () => {
  const page = (originals, installed = []) => {
    const context = require('node:vm').createContext({ Route: { ...require('../app/lib/route') }, Intl });
    require('node:vm').runInContext(`${read('app/ui/pages.js')}\n;globalThis.ui = { App, index, routeOf };`, context);
    const { App, index, routeOf } = context.ui;
    App.S = { engine: { originals }, games: installed, downloads: [] };
    App.pass = [{ id: 'A', ids: ['A'], title: 'Morrowind', original: true, emulated: { id: 'A', bytes: 0 }, pc: null, cloud: { id: 'A' } }];
    App.owned = [{ id: 'C', ids: ['C'], title: 'Fuzion Frenzy', original: true, emulated: { id: 'C', bytes: 0 }, pc: null, cloud: null, owned: true }];
    index();
    return ['A', 'C'].map((id) => { const r = routeOf(App.byId.get(id)); return [r.primary, ...r.secondary].join(); });
  };
  assert.deepEqual(page(false), ['cloud', 'none']);
  assert.deepEqual(page(true), ['cloud,install', 'install']);
  assert.deepEqual(page(true, [{ storeId: 'A', installState: 'staged', launchAvailable: true }])[0], 'play,cloud,remove');
});

test('a release has notes for this version, and the app starts through start.js', () => {
  const { version, main } = JSON.parse(read('app/package.json'));
  assert.match(read('CHANGELOG.md'), new RegExp(`^## ${version.replaceAll('.', '\\.')}$`, 'm'));
  assert.equal(main, 'start.js');
});

test('every button on a page has something to do', () => {
  const acts = read('app/ui/app.js').match(/const acts = \{([\s\S]*?)\n\};/)[1];
  const names = new Set([...acts.matchAll(/^ {2}'?([\w-]+)'?(?::|,$)/gm)].map((m) => m[1]));
  for (const [, name] of read('app/ui/pages.js').matchAll(/data-act="([\w-]+)"/g)) assert.ok(names.has(name), name);
});
