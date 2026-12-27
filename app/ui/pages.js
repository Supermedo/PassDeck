'use strict';
// What each page looks like. Every function returns HTML from the current state; nothing here acts.
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (n) => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
/** Text in which {view} and {menu} become the symbols on those two buttons. */
const withKeys = (text) => esc(text).replace(/\{(view|menu)\}/g, (_, n) => `<b class="key pad" role="img" aria-label="${n === 'view' ? 'View button' : 'Menu button'}">${icon(n)}</b>`);
const pic = (url, w, h) => `${url}?w=${w}&h=${h}&q=85`;
const size = (b, exact) => (!b ? '' : b >= 1e9 ? `${(b / 1e9).toFixed(exact || b < 1e10 ? 1 : 0)} GB` : `${Math.max(1, Math.round(b / 1e6))} MB`);
const eta = (s) => (!Number.isFinite(s) || s <= 0 ? '' : s < 90 ? 'about a minute left' : s < 5400 ? `${Math.round(s / 60)} min left` : `${(s / 3600).toFixed(1)} h left`);
const plain = (s) => s.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

const MARKETS = 'AR AU AT BE BR CA CL CO CZ DK FI FR DE GR HK HU IN IE IL IT JP KR MX NL NZ NO PL PT SA SG SK ZA ES SE CH TW TR AE GB US'.split(' ');
const regions = new Intl.DisplayNames(['en'], { type: 'region' });
const PHASES = { initializing: 'Preparing', metadata: 'Preparing', downloading: 'Downloading', finalizing: 'Finishing', complete: 'Finishing' };
const STEP_ACTIVE = ['preparing', 'running', 'stopping', 'finalizing'];

// Shared by the pages and by app.js.
const App = {
  S: null, pass: [], owned: null, store: null, extra: [], // as received: Game Pass, owned, for sale, search results
  games: [], mine: [], byId: new Map(),                   // joined by index()
  rows: { recent: [], popular: [] }, catalogError: null, storeError: null, ownedBusy: false, adding: null,
  browse: { show: 'all', genre: '', sort: 'popular' }, section: 'installed', mineGenre: '', // '' is every category
  shelves: {},                                            // the store by genre: {rows}, {busy} or {error}
  query: '', found: { query: '', ids: [], busy: false }, text: {}, media: {}, market: null, id: null, // media: {videos, photos} by game, null while it loads
};
const routeOf = (g) => Route.decide(g, App.S || {});
const gameFor = (id) => (id && App.byId.get(id)) || null;

/** One entry per game, however many lists it is in: `pass`, `owned`, or `shop` when it can only be bought. */
function index() {
  const byTitle = new Map();
  App.byId = new Map();
  const put = (source, flags) => {
    const g = { ...source, ids: [...source.ids], pc: source.pc && { ...source.pc }, cloud: source.cloud && { ...source.cloud }, ...flags };
    if (!g.pc && g.emulated && App.S && App.S.engine && App.S.engine.originals) g.pc = { ...g.emulated };
    for (const id of [g.id, ...g.ids]) App.byId.set(id, g);
    if (g.xboxTitleId && !byTitle.has(g.xboxTitleId)) byTitle.set(g.xboxTitleId, g);
    return g;
  };
  App.games = App.pass.map((g) => put(g, { pass: true }));
  App.mine = [...new Set((App.owned || []).map((own) => {
    const g = App.byId.get(own.id) || byTitle.get(own.xboxTitleId);
    if (!g) return put(own, { owned: true });
    g.owned = true;
    g.pc = own.pc ? { ...own.pc } : g.pc; // the copy that stays when Game Pass ends
    g.cloud ||= own.cloud;
    if (!g.ids.includes(own.id)) g.ids.push(own.id);
    App.byId.set(own.id, g);
    return g;
  }))];
  for (const g of [...((App.store && App.store.games) || []), ...App.extra]) {
    const known = App.byId.get(g.id);
    if (known) known.price ||= g.price; else put(g, { shop: true });
  }
  const start = App.S && App.S.start;
  if (start && !App.byId.has(start.id)) put(start, {});
}

const formats = new Map();
function money(value, currency) {
  if (!formats.has(currency)) formats.set(currency, new Intl.NumberFormat('en-US', { style: 'currency', currency }));
  return formats.get(currency).format(value);
}
const percent = (p) => Math.round((1 - p.now / p.full) * 100);
function cost(g) {
  const p = g.price;
  if (g.owned) return 'Owned';
  if (!p) return g.pass ? '' : 'See price';
  if (!p.now) return 'Free';
  return p.now < p.full ? `<span class="off">-${percent(p)}%</span>${esc(money(p.now, p.currency))} <s>${esc(money(p.full, p.currency))}</s>` : esc(money(p.now, p.currency));
}

function filtered() {
  const { show, genre, sort } = App.browse;
  const recent = new Set(App.rows.recent);
  const list = App.games.filter((g) => ({ all: true, cloud: g.cloud, pc: g.pc && !g.pc.blocked, both: g.cloud && g.pc && !g.pc.blocked, new: recent.has(g.id) }[show])
    && (!genre || g.categories.includes(genre)));
  if (sort === 'az') return list.sort((a, b) => plain(a.title).localeCompare(plain(b.title)));
  if (sort === 'new') return list.sort((a, b) => (b.released || '').localeCompare(a.released || ''));
  const rank = new Map(App.rows.popular.map((id, i) => [id, i]));
  return list.sort((a, b) => (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
}

const genreName = (g) => ({ 'Role playing': 'Role-playing', 'Multi-Player Online Battle Arena': 'Battle arena' }[g] || g);
/** [{name, n, g}], most games first. `g` is a well-known game of that genre, for the picture; no game stands for two. */
function genresOf(list, popular = []) {
  const rank = new Map(popular.map((id, i) => [id, i])), used = new Set();
  return Route.GENRES.map((name) => ({ name, games: list.filter((g) => g.categories.includes(name)) })).filter((x) => x.games.length)
    .sort((a, b) => b.games.length - a.games.length).map(({ name, games }) => {
      const best = games.filter((g) => g.hero).sort((a, b) => (a.categories[0] !== name) - (b.categories[0] !== name) || (rank.get(a.id) ?? 999) - (rank.get(b.id) ?? 999));
      const g = best.find((x) => !used.has(x)) || best[0] || null;
      used.add(g);
      return { name, n: games.length, g };
    });
}
let genreMemo = {};
function passGenres() {
  if (genreMemo.of !== App.games) genreMemo = { of: App.games, list: genresOf(App.games, App.rows.popular).filter((x) => x.n > 2) };
  return genreMemo.list;
}
/** Categories as pictures. `on` marks the chosen one, where the page stays the same. */
const genreCards = (key, act, list, on = null) => list.map(({ name, n, g }) => `<button class="f card genre" data-key="${key}-${esc(name)}" data-act="${act}" data-arg="${esc(name)}" ${on === null ? '' : `aria-pressed="${on === name}" ${on === name ? 'data-first' : ''}`}>
  ${g && g.hero ? `<img alt="" src="${esc(pic(g.hero, 480, 270))}">` : ''}<span>${esc(name ? genreName(name) : 'All games')}${n ? `<small>${count(n, 'game')}</small>` : ''}</span></button>`).join('');

function found() {
  const words = plain(App.query).split(' ').filter(Boolean);
  if (!words.length) return [];
  const score = (t) => (t.startsWith(words.join(' ')) ? 0 : t.split(' ').some((w) => w.startsWith(words[0])) ? 1 : 2);
  return [...new Set([...App.games, ...App.mine])].map((g) => [g, plain(g.title)])
    .filter(([, t]) => words.every((w) => t.includes(w) || t.replace(/ /g, '').includes(w)))
    .sort((a, b) => score(a[1]) - score(b[1]) || a[1].length - b[1].length).slice(0, 48).map(([g]) => g);
}

/** kind: 'poster', 'sq' or 'wide'. `sale` shows the price instead of the ways to play. */
function tile(g, key, kind = 'poster', sale = false) {
  const { installed, download, progress } = routeOf(g);
  const ready = Route.startable(installed);
  const loading = download && (progress === null ? transfer(download, g).state : `${Math.floor(progress * 100)}%`);
  const badges = [ready && `<i class="own">${icon('check')}</i>`, g.cloud && `<i>${icon('cloud')}</i>`, g.pc && !g.pc.blocked && !ready && `<i>${icon('down')}</i>`];
  const ways = [ready && 'installed', g.cloud && 'cloud', g.pc && (g.pc.blocked ? 'PC version blocked by anti-cheat' : 'download')].filter(Boolean).join(', ');
  const [url, w, h] = { poster: [g.poster || g.tile, 316, 474], sq: [g.tile || g.poster, 336, 336], wide: [g.hero || g.tile, 600, 338] }[kind];
  const foot = download ? `<span class="cost loading">${icon(download.status === 'paused' ? 'pause' : 'down')}${loading}${bar(progress === null ? null : Math.floor(progress * 100) / 100, download.status !== 'paused')}</span>` : sale || g.shop ? `<span class="cost">${g.pass && !g.owned ? '<span class="tag">Game Pass</span>' : ''}${cost(g)}</span>` : !g.cloud && !g.pc ? '<span class="cost">Console only</span>' : `<span class="badges">${badges.filter(Boolean).join('')}</span>`;
  return `<button class="f tile ${kind}" data-key="${esc(key)}" data-game="${g.id}" aria-label="${esc(g.title)}, ${download ? `download ${loading}` : g.shop ? 'in the store' : ways || 'console only'}">
    <span class="name">${esc(g.title)}</span>${url ? `<img loading="lazy" alt="" src="${esc(pic(url, w, h))}">` : ''}${foot}</button>`;
}
function card(key, name, text, g, act, arg = '') {
  return `<button class="f card" data-key="c-${key}" data-act="${act}" data-arg="${arg}">${g && g.hero ? `<img alt="" src="${esc(pic(g.hero, 640, 360))}">` : ''}<span>${esc(name)}<small>${esc(text)}</small></span></button>`;
}

const pick = (ids) => ids.map(gameFor).filter(Boolean);
/** What you would have to buy comes first; what you already have access to, last. */
const toBuy = (ids) => { const rank = (g) => (g.owned ? 2 : g.pass ? 1 : 0); return pick(ids).sort((a, b) => rank(a) - rank(b)); };
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const inSteam = (g) => g.ids.concat(g.id).some((id) => App.S.steam.games.includes(id));

/** [{name, kind, sale, list}] or {cards}. Empty rows are left out. */
function homeRows() {
  const { S, games, rows } = App;
  const recent = pick(S.settings.recent.map((r) => r.id)), popular = pick(rows.popular), added = pick(rows.recent);
  const here = [...new Set([...games, ...App.mine])].filter((g) => Route.findInstalled(g, S.games));
  const coming = [...new Set(pick(S.downloads.map((d) => d.productId)))].filter((g) => Route.findDownload(g, S.downloads));
  const deals = App.store ? toBuy(App.store.rows.deals) : [];
  const best = Math.max(0, ...deals.filter((g) => g.price).map((g) => percent(g.price)));
  const small = games.filter((g) => g.pc && !g.pc.blocked && g.pc.bytes > 2e8 && g.pc.bytes < 5e9).sort((a, b) => (b.released || '').localeCompare(a.released || ''));
  return [
    recent.length ? { name: 'Jump back in', kind: 'sq', list: recent } : { name: 'Popular on Game Pass', kind: 'sq', list: popular.slice(0, 10) },
    { name: 'Downloading', kind: 'sq', list: coming },
    { cards: card('pass', 'Game Pass', count(games.length, 'game'), added[0], 'tab', 'pass')
      + card('mine', 'My games', [count(S.games.length, 'installed', 'installed'), App.owned && `${App.owned.length} owned`].filter(Boolean).join(', '), here[0] || App.mine[0] || popular[1], 'tab', 'mine')
      + card('store', 'Store', best ? `Up to ${best}% off` : 'Buy games to keep', deals[0] || popular[2], 'tab', 'store') },
    { name: 'Browse Game Pass by category', cards: genreCards('hg', 'browse-genre', passGenres()) },
    { name: 'On this device', list: here },
    { name: 'Recently added to Game Pass', list: added },
    { name: 'On sale in the store', kind: 'wide', sale: true, list: deals },
    { name: 'Most popular', list: popular },
    { name: 'Small downloads, under 5 GB', list: S.downloadsEnabled ? small : [] },
    { name: 'Play with touch', list: games.filter((g) => g.cloud && g.cloud.touch) },
  ];
}
/** The store has every genre, also those that are not among today's lists. */
function storeGenres({ games, rows }) {
  const known = new Map(genresOf([...pick(rows.best), ...games, ...App.games], rows.best).map((x) => [x.name, x.g]));
  return Route.GENRES.map((name) => ({ name, n: 0, g: known.get(name) }));
}
const storeRows = ({ games, rows }) => [
  { name: 'On sale', kind: 'wide', sale: true, list: toBuy(rows.deals) },
  { cards: card('all', 'Full Xbox store', 'Every game, on Microsoft’s own page', pick(rows.best)[0], 'xbox-store') + card('find', 'Search the store', 'PC and console games', pick(rows.best)[1], 'tab', 'search') },
  { name: 'Browse the store by category', cards: genreCards('sg', 'store-genre', storeGenres({ games, rows })) },
  { name: 'Best sellers', sale: true, list: toBuy(rows.best) },
  { name: 'Free to play', sale: true, list: pick(rows.free) },
];
function shelves(rows) {
  return `<section class="lead" id="lead"></section><div id="rows">${rows.map((row, i) => {
    if (row.cards !== undefined) return !row.cards ? '' : `<section class="shelf">${row.name ? `<h2>${esc(row.name)}</h2>` : ''}<div class="row" data-scroll="r${i}-cards">${row.cards}</div></section>`;
    const list = [...new Set(row.list)].slice(0, 30);
    return list.length ? `<section class="shelf"><h2>${esc(row.name)}</h2><div class="row" data-scroll="r${i}-${esc(row.name)}">${list.map((g) => tile(g, `h-${row.name}-${g.id}`, row.kind, row.sale)).join('')}</div></section>` : '';
  }).join('')}</div>`;
}

/** p is 0 to 1, or null while the size is not known: then something moves, but no amount is claimed. */
const bar = (p, moving) => `<span class="bar ${moving ? (p === null ? 'busy' : '') : 'idle'}" role="progressbar" ${p === null ? '' : `aria-valuenow="${Math.floor(p * 100)}"`}><b style="transform:scaleX(${(p ?? (moving ? 1 : 0)).toFixed(3)})"></b></span>`;
/** A download in words. The engine leaves out what it does not know yet, and nothing is made up for it. */
function transfer(d, g) {
  const about = g && g.pc && g.pc.bytes, p = Route.progressOf(d, about), total = d.totalBytes || about, done = d.downloadedBytes || 0;
  const live = d.status === 'running' && d.phase === 'downloading', speed = (live && d.bytesPerSecond) || 0;
  const state = d.cancelling ? 'Stopping' : d.status === 'paused' ? 'Paused' : d.status === 'failed' ? 'Download failed'
    : d.status === 'queued' && d.waiting !== false ? 'Waiting for its turn' : PHASES[d.phase] || 'Preparing';
  return { p, state, moving: ['running', 'queued'].includes(d.status), percent: p === null ? '' : `${Math.floor(p * 100)}%`,
    facts: [p !== null ? `${size(done, true) || '0 MB'} of ${d.totalBytes ? '' : 'about '}${size(total)}` : done ? `${size(done, true)} so far` : '',
      speed && `${size(speed)}/s`, speed && eta((total - done) / (d.etaBytesPerSecond || speed))].filter(Boolean) };
}
/** Trailers first, then photos: what the row on a game's page shows and the full-screen view steps through. */
const mediaList = (m) => (m ? [...m.videos.map((v) => ({ ...v, video: true })), ...m.photos] : []);
function gallery(g) {
  const m = App.media[g.id], list = mediaList(m);
  if (m === undefined || (m && !list.length)) return '';
  const name = !m || (m.videos.length && m.photos.length) ? 'Trailers and photos' : m.videos.length ? 'Trailers' : 'Photos';
  const shots = m ? list.map((x, i) => `<button class="f shot" data-key="md-${i}" data-act="media" data-arg="${i}" aria-label="${esc(x.video ? `Play trailer: ${x.title}` : `Photo ${i + 1 - m.videos.length}${x.text ? `: ${x.text}` : ''}`)}">
    ${x.video && !x.image ? '' : `<img loading="lazy" alt="" src="${esc(pic(x.video ? x.image : x.url, 480, 270))}">`}${x.video ? `<i>${icon('play')}</i><span>${esc(x.title)}</span>` : ''}</button>`).join('')
    : '<div class="shot"></div>'.repeat(5);
  return `<section class="shelf gallery"><h2>${name}</h2><div class="row" data-scroll="media">${shots}</div></section>`;
}
const thumb = (g) => (g && g.poster ? `<img alt="" src="${esc(pic(g.poster, 92, 138))}">` : '');

function catalogState() {
  return App.catalogError
    ? `<div class="empty"><h2>Could not load Game Pass</h2><p>${esc(App.catalogError)}</p><button class="f btn go" data-first data-key="retry" data-act="reload">Try again</button></div>`
    : '<div class="empty"><h2>Loading Game Pass</h2><p>Getting the current list of games for your region.</p></div>';
}

function downloadRow(d) {
  const g = gameFor(d.productId), t = transfer(d, g), failed = d.status === 'failed';
  return `<button class="f item loads ${failed ? 'err' : ''}" data-key="d-${esc(d.id)}" data-act="download" data-arg="${esc(d.id)}">${thumb(g)}
    <span class="grow"><span class="dl-top"><b>${esc(g ? g.title : d.title)}</b><strong>${failed ? '' : t.percent}</strong></span>${failed ? '' : bar(t.p, t.moving)}
      <span class="dl-more"><span>${esc(failed ? d.error || t.state : t.state)}</span>${failed ? '' : t.facts.map((x) => `<span>${esc(x)}</span>`).join('')}</span></span></button>`;
}

const pages = {
  welcome() {
    const m = App.market || 'US';
    const places = MARKETS.map((c) => [c, regions.of(c)]).sort((a, b) => a[1].localeCompare(b[1]));
    return `<div class="sheet"><h1>Where is your Game Pass from?</h1>
      <p>This picks the games you see and the store your downloads are licensed from.</p>
      <div class="places">${places.map(([c, n]) => `<button class="f chip" data-key="m-${c}" ${c === m ? 'data-first' : ''} aria-pressed="${c === m}" data-act="market" data-arg="${c}">${esc(n)}</button>`).join('')}</div>
      <p>PassDeck is unofficial and is not made or approved by Microsoft. Cloud games run on Xbox’s own website. Downloads use Nexus Launcher, an open-source engine that Microsoft has not approved, so use it at your own risk. You need your own Game Pass.</p>
      <button class="f btn go" data-key="start" data-act="welcome-done">Continue with ${esc(regions.of(m))}</button></div>`;
  },

  start() {
    const g = App.S.start;
    return g ? `<div class="starting"><div><h1>${esc(g.title)}</h1><p class="route">${App.S.closing || (App.S.session && App.S.session.status === 'stopping') ? 'Closing' : 'Starting'}</p>${bar(null, true)}${App.S.closing ? '' : `<p class="quiet">${withKeys('To exit the game or to type, hold the two small buttons {view} + {menu} together.')}</p>`}</div></div>` : '';
  },

  home: () => (App.games.length ? shelves(homeRows()) : `<div></div>${catalogState()}`),

  store() {
    if (App.store) return shelves(storeRows(App.store));
    return `<div></div>${App.storeError
      ? `<div class="empty"><h2>Could not load the store</h2><p>${esc(App.storeError)}</p><button class="f btn go" data-first data-key="retry-store" data-act="reload-store">Try again</button></div>`
      : '<div class="empty"><h2>Loading the store</h2><p>Getting today’s prices for your region.</p></div>'}`;
  },

  /** One category of the store. */
  genre() {
    const name = App.id, shelf = App.shelves[name] || { busy: true }, n = App.games.filter((g) => g.categories.includes(name)).length;
    const part = (title, ids) => { const list = [...new Set(toBuy(ids))]; return list.length ? `<h2 class="part">${title}</h2><div class="grid">${list.map((g) => tile(g, `${title}-${g.id}`, 'poster', true)).join('')}</div>` : ''; };
    const rows = shelf.rows && part('On sale', shelf.rows.deals) + part('Best sellers', shelf.rows.best) + part('Free to play', shelf.rows.free);
    return `<div class="tools head"><h1>${esc(genreName(name))}</h1>${n ? `<button class="f chip" data-key="to-pass" data-act="browse-genre" data-arg="${esc(name)}">${count(n, 'game')} in Game Pass</button>` : ''}</div>
      ${rows || (shelf.busy ? '<p class="quiet">Getting today’s prices for your region.</p>'
        : `<div class="empty"><h2>Nothing to show here</h2><p>${esc(shelf.error || 'The store lists no games in this category today.')}</p><button class="f btn go" data-key="retry-genre" data-act="reload-genre">Try again</button></div>`)}`;
  },

  pass() {
    if (!App.games.length) return catalogState();
    const { show, genre, sort } = App.browse;
    const kinds = [['all', 'All'], ['cloud', 'Cloud'], ['pc', 'Download'], ['both', 'Both'], ['new', 'Recently added']];
    const list = filtered();
    const all = { name: '', n: App.games.length, g: pick(App.rows.popular).find((g) => g.hero && !passGenres().some((x) => x.g === g)) };
    return `<div class="row genres" data-scroll="genres">${genreCards('pg', 'genre', [all, ...passGenres()], genre)}</div>
      <div class="tools">${kinds.map(([k, n]) => `<button class="f chip" data-key="k-${k}" aria-pressed="${show === k}" data-act="show" data-arg="${k}">${n}</button>`).join('')}
      <button class="f chip" data-key="sort" data-act="sort">Sort: ${{ popular: 'Popular', az: 'A to Z', new: 'Newest' }[sort]}</button>
      <span class="count">${list.length} ${list.length === 1 ? 'game' : 'games'}</span></div>
      ${list.length ? `<div class="grid">${list.map((g) => tile(g, `b-${g.id}`)).join('')}</div>`
        : '<div class="empty"><h2>No games match</h2><p>Pick another category, or choose All.</p></div>'}`;
  },

  search() {
    const list = found(), have = new Set(list), { ids, busy, query } = App.found;
    const shop = query === App.query.trim() ? pick(ids).filter((g) => !have.has(g)) : [];
    const none = App.query.trim().length > 1 && !busy && !list.length && !shop.length;
    return `<div class="tools"><input class="f find" data-key="find" data-first type="text" placeholder="Search Game Pass, your games and the store" aria-label="Search" value="${esc(App.query)}" autocomplete="off"></div>
      ${App.query.trim() ? '' : `<h2 class="part">Browse Game Pass by category</h2><div class="cards">${genreCards('fg', 'browse-genre', passGenres())}</div>`}
      ${list.length ? `<h2 class="part">Game Pass and your games</h2><div class="grid">${list.map((g) => tile(g, `s-${g.id}`)).join('')}</div>` : ''}
      ${shop.length ? `<h2 class="part">In the store</h2><div class="grid">${shop.map((g) => tile(g, `s-${g.id}`, 'poster', true)).join('')}</div>` : ''}
      ${busy ? '<p class="quiet">Searching the store</p>' : ''}
      ${none ? `<div class="empty"><h2>Nothing found for “${esc(App.query)}”</h2><p>Check the spelling, or look on Xbox’s own store page.</p><button class="f btn" data-key="site" data-act="xbox-store">Open the Xbox store</button></div>` : ''}`;
  },

  game() {
    const g = gameFor(App.id);
    if (!g) return catalogState();
    const r = routeOf(g), s = App.S.session, d = r.download, can = Route.controlsOf(d), free = g.price && !g.price.now;
    const running = s && r.installed && s.gameId === r.installed.id && STEP_ACTIVE.includes(s.status);
    const blocked = g.pc && g.pc.blocked;
    /** act: [symbol, name, small line, tone] */
    const looks = {
      play: ['play', 'Play', 'On this device', 'go'],
      cloud: ['cloud', 'Play from cloud', g.cloud && (g.cloud.touch ? 'Controller or touch' : 'With a controller'), 'go'],
      originals: ['down', 'Install', App.S.originals.busy ? `Getting ready, ${App.S.originals.percent || 0}%` : 'Needs one more download first', 'go'],
      install: ['down', blocked ? 'Install anyway' : 'Install', esc(g.pc && size(g.pc.bytes)), 'go'],
      buy: ['store', free ? 'Get it free' : 'Buy', free ? '' : cost(g), 'go'],
      pause: ['pause', 'Pause', ''], resume: ['play', 'Resume', '', 'go'], cancel: ['cancel', 'Cancel', ''],
      downloads: ['down', 'See download', ''], remove: ['bin', 'Uninstall', '', 'bad'],
      stop: ['stop', 'Exit game', 'Save in the game first', 'bad'], return: ['play', 'Back to the game', '', 'go'], back: ['home', 'Back', ''],
      steam: ['steam', App.adding === g.id ? 'Adding to Steam' : 'Add to Steam', 'Start it from your library'],
    };
    const wanted = running ? [...(App.S.over ? ['return'] : []), 'stop'] : [r.primary, ...r.secondary].flatMap((a) => (a === 'none' ? [] : a !== 'downloads' || !d ? [a]
      : r.primary !== a || can.length > 1 || can[0] === 'resume' ? can : [a, ...can])); // never "Cancel" as the first button
    if (App.S.steam.available && !(g.shop && !r.installed) && !inSteam(g) && (g.cloud || g.pc)) wanted.push('steam');
    if (!wanted.length) wanted.push('back');
    const own = { stop: 'stop', return: 'resume', back: 'back', steam: 'steam' }; // the others go through doAction
    const actions = wanted.map((a, i) => {
      const [symbol, name, small, tone = ''] = looks[a];
      return `<button class="f act ${i ? '' : `main ${tone}`} ${tone === 'bad' ? 'bad' : ''}" ${i ? '' : 'data-first'} data-key="act-${a}" data-act="${own[a] || 'do'}" data-arg="${a}" ${a === 'steam' ? `aria-disabled="${App.adding === g.id}"` : ''}>${icon(symbol)}<span>${name}${small ? `<small>${small}</small>` : ''}</span></button>`;
    }).join('');
    const t = d && !running && transfer(d, g);
    const meta = [g.publisher, ...g.categories.slice(0, 2).map(genreName), g.released && g.released.slice(0, 4), g.age && `Age ${g.age}+`].filter(Boolean);
    const facts = [g.pc && g.pc.bytes && ['Download size', size(g.pc.bytes)], g.cloud && ['Cloud controls', g.cloud.touch ? 'Controller or touch' : 'Controller'],
      ...(g.features.length ? [['Features', g.features.slice(0, 6).join(', ')]] : [])].filter(Boolean);
    const tips = [
      r.primary === 'buy' && 'You buy on Microsoft’s own page, with your Microsoft account. PassDeck never sees your payment details.',
      g.shop && !g.pc && !g.cloud && 'This game only runs on an Xbox console. You could not play it here.',
      g.original && !g.pc && !g.emulated && !Route.startable(r.installed) && 'This is an original Xbox game. There is no PC version of it that you could install here.',
      g.original && (g.pc || g.emulated) && !Route.startable(r.installed) && 'This is an original Xbox game. Playing its PC version on Linux is new, so it may not work yet.',
      g.original && (g.pc || g.emulated) && 'When you play the installed game, its saves stay on this device. They are not synced with your Xbox or the cloud.',
      blocked && !r.installed && 'The PC version’s anti-cheat is listed as blocking Linux, so it probably will not run here. Source: areweanticheatyet.com.',
      g.pc && g.pc.risky && 'The PC version’s anti-cheat has known problems on Linux, so online play may not work. Source: areweanticheatyet.com.',
      g.cloud && g.pc && g.cloud.id !== g.pc.id && 'The cloud and PC versions are separate releases, so your save may not carry over between them.',
      g.eaPlay && g.pc && 'This game comes from EA Play. The PC version may need EA’s own launcher, which may not work here.'].filter(Boolean);
    return `<article class="game"><section class="hero">
        <div class="tags">${g.pass ? '<span class="tag">Game Pass</span>' : ''}${g.owned ? '<span class="tag plain">Owned</span>' : ''}${inSteam(g) ? '<span class="tag plain">In Steam</span>' : ''}</div>
        <h1>${esc(g.title)}</h1>
        <div class="meta">${meta.map((m) => `<span>${esc(m)}</span>`).join('')}</div>
        ${t ? `<div class="dl"><div class="dl-top"><b>${esc(t.state)}</b><strong>${t.percent}</strong></div>${bar(t.p, t.moving)}<div class="dl-more">${t.facts.map((x) => `<span>${esc(x)}</span>`).join('')}</div></div>`
          : `<p class="route">${esc(running ? s.phase || 'Starting' : r.note)}</p>`}
        <div class="acts">${actions}</div>
        ${tips.map((x) => `<p class="tip">${x}</p>`).join('')}</section>
      ${gallery(g)}
      <section class="more">${facts.length ? `<dl class="facts">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>` : ''}
        ${App.text[g.id] ? `<h2>About this game</h2><p class="desc">${esc(App.text[g.id])}</p>` : ''}</section></article>`;
  },

  mine() {
    const { S, section } = App, e = S.engine;
    const known = (x) => gameFor(x.storeId) || gameFor(x.offerProductId);
    const active = S.downloads.filter((d) => ['running', 'queued', 'paused', 'failed'].includes(d.status));
    const steam = pick(S.steam.games);
    const playable = (g) => (g.cloud || g.pc ? 0 : 1);
    const owned = [...App.mine].sort((a, b) => playable(a) - playable(b) || plain(a.title).localeCompare(plain(b.title)));
    const parts = [['installed', 'mine', 'Installed', S.games.length], ['owned', 'shelf', 'Owned games', App.owned ? owned.length : ''], ['downloads', 'down', 'Downloads', active.length], ...(S.steam.available ? [['steam', 'steam', 'In Steam', steam.length]] : [])];
    const grid = (all) => {
      const list = [...new Set(all)], genres = list.length > 8 ? genresOf(list).filter((x) => x.n > 1) : [], on = genres.some((x) => x.name === App.mineGenre) ? App.mineGenre : '';
      const chips = genres.length > 1 ? `<div class="tools">${[{ name: '', n: list.length }, ...genres].map((x) => `<button class="f chip" data-key="mg-${esc(x.name)}" aria-pressed="${on === x.name}" data-act="mine-genre" data-arg="${esc(x.name)}">${esc(x.name ? genreName(x.name) : 'All')} <b>${x.n}</b></button>`).join('')}</div>` : '';
      return `${chips}<div class="grid">${list.filter((g) => !on || g.categories.includes(on)).map((g) => tile(g, `m-${g.id}`)).join('')}</div>`;
    };
    const empty = (title, text, button = '') => `<div class="empty"><h2>${title}</h2><p>${text}</p>${button}</div>`;
    const find = '<button class="f btn go" data-key="find-pc" data-act="find-pc">Find games to install</button>';
    const ready = e.status === 'ready' && e.signedIn && e.runtime && !e.again;
    const main = {
      installed: () => {
        const odd = S.games.filter((x) => !known(x)); // imported, or no longer listed anywhere
        return S.games.length ? grid(S.games.map(known).filter(Boolean)) + odd.map((x) => `<button class="f item" data-key="g-${esc(x.id)}" data-act="own" data-arg="${esc(x.id)}"><span class="grow">${esc(x.title)}<small>${Route.startable(x) ? 'Ready to play' : x.installState === 'staged' ? 'Cannot start on this device yet' : 'Not finished'}</small></span></button>`).join('')
          : empty('No games installed yet', 'Pick a game with the download symbol and choose Install. If it is also a cloud game, you can stream it while it downloads.', S.downloadsEnabled ? find : '');
      },
      owned: () => (owned.length ? grid(owned)
        : App.ownedBusy ? empty('Checking what you own', 'Microsoft confirms each game, so this can take a minute the first time.')
          : !S.downloadsEnabled || !e.signedIn ? empty('Sign in to see the games you own', 'This uses the sign-in for downloads, which is separate from cloud play.', '<button class="f btn go" data-key="own-setup" data-act="go" data-arg="setup">Sign in</button>')
            : e.again ? empty('Your games could not be checked', 'Microsoft does not say which games you own until you sign in again.')
            : empty(App.owned ? 'No owned games found' : 'Your games could not be checked', App.owned ? 'Games you buy from Microsoft show up here.' : esc(App.ownedError || 'The download engine is still starting.'), '<button class="f btn" data-key="own-retry" data-act="reload-owned">Check again</button>')),
      downloads: () => (active.length ? active.map(downloadRow).join('') : empty('Nothing is downloading', 'Downloads continue while you use PassDeck, and pause when you close it.', S.downloadsEnabled ? find : '')),
      steam: () => (steam.length ? grid(steam) : empty('No games in Steam yet', 'Open a game here and choose Add to Steam. It gets its own place in your Steam library and starts from there.')),
    };
    return `<div class="mine"><nav class="side" aria-label="My games">${parts.map(([k, i, n, c]) => `<button class="f" data-key="p-${k}" ${k === section ? 'data-first' : ''} aria-pressed="${k === section}" data-act="section" data-arg="${k}">${icon(i)}${n}<b>${c}</b></button>`).join('')}</nav>
      <div class="main">${!S.downloadsEnabled ? `<button class="f item" data-key="on" data-act="toggle" data-arg="downloads"><span class="num">!</span><span class="grow">Downloads are turned off<small>Turn them on to install PC games and see what you own</small></span></button>`
        : ready ? '' : `<button class="f item" data-key="setup" data-act="go" data-arg="setup"><span class="num">!</span><span class="grow">${e.again ? 'Sign in again' : 'Finish setting up downloads'}<small>${esc(e.error || (e.again ? 'Microsoft wants it before you can install games' : 'A few steps, all in Gaming Mode'))}</small></span></button>`}
      ${(main[section] || main.installed)()}</div></div>`;
  },

  setup() {
    const e = App.S.engine;
    const up = e.status === 'ready' && e.backend === 'ready';
    const broken = ['failed', 'missing', 'stopped'].includes(e.status);
    const steps = [
      ['Download engine', up, e.error || (e.status === 'ready' ? 'Getting its sign-in component' : 'Starting'), broken && ['engine-restart', 'Try again'], 'Ready'],
      ['Browser for signing in', e.browserReady, e.browserBusy || 'Microsoft sign-in opens in a browser. None is ready yet, so this installs Chromium for your user only.',
        !e.browserBusy && ['browser-install', 'Install Chromium'], (e.browser && e.browser.name) || 'Ready'],
      ['Microsoft account', e.signedIn && !e.signingIn && !e.again, e.signingIn ? e.note || 'Finish signing in, in the browser window. To type there, hold {view} + {menu} together.'
        : e.again ? `Microsoft did not confirm the licences of ${e.account}. Sign in once more with this account. If that does not help, look at its Game Pass on Xbox's site` : 'Use the account that has Game Pass. This sign-in is separate from cloud play.',
        e.signingIn ? ['sign-in-cancel', 'Cancel'] : ['sign-in', e.again ? 'Sign in again' : 'Sign in'], e.account || 'Signed in'],
      ['Game runtime', !!e.runtime, e.runtimeBusy || 'Lets Windows games run on SteamOS. About 375 MB, downloaded once.', !e.runtimeBusy && ['runtime-install', 'Install runtime'], 'Installed'],
    ];
    const now = steps.findIndex(([, ok]) => !ok);
    return `<div class="sheet"><h1>Set up downloads</h1><p>Cloud games work without any of this. Not every PC game runs on SteamOS, and games with strict anti-cheat usually do not.</p>
      ${steps.map(([name, ok, text, act, done], i) => {
        const go = i === now && act;
        return `<button class="f item ${ok ? 'done' : ''}" ${i === now ? 'data-first' : ''} data-key="step-${i}" ${!go ? '' : act[0] === 'sign-in' ? 'data-act="sign-in"' : `data-act="job" data-arg="${act[0]}"`}>
          <span class="num">${ok ? icon('check') : i + 1}</span><span class="grow">${name}<small>${withKeys(ok ? done : text)}</small></span>${go ? `<span class="btn go">${act[1]}</span>` : ''}</button>`;
      }).join('')}
      ${now < 0 ? '<div class="acts"><button class="f btn go" data-first data-key="ready" data-act="find-pc">Browse downloadable games</button></div>' : ''}</div>`;
  },

  settings() {
    const { S, games } = App, s = S.settings, e = S.engine;
    const item = (key, name, text, val, act, arg = '', on = false) => `<button class="f item" data-key="set-${esc(key)}" data-act="${act}" data-arg="${esc(arg)}"><span class="grow">${esc(name)}<small>${esc(text)}</small></span><span class="val ${on ? 'on' : ''}">${esc(val)}</span></button>`;
    const toggle = (key, name, text) => item(key, name, text, s[key] ? 'On' : 'Off', 'toggle', key, s[key]);
    const added = new Set(S.libraries.map((l) => l.path));
    const place = (l) => item(`lib-${l.id}`, l.id === 'default' ? 'Internal storage' : l.name, l.path,
      l.isDefault ? 'Default' : l.available === false && l.id !== 'default' ? 'Not connected' : 'Make default', 'lib', l.id, l.isDefault);
    const downloads = S.downloadsEnabled ? [
      item('setup', 'Download setup', e.error || (e.again ? 'Microsoft wants you to sign in again' : e.signedIn ? `Signed in as ${e.account}` : 'Not signed in'), e.again ? 'Sign in again' : e.signedIn && e.runtime ? 'Ready' : 'Set up', 'go', 'setup', !!(e.signedIn && e.runtime && !e.again)),
      ...S.libraries.map(place),
      ...S.drives.filter((d) => !added.has(d.games)).map((d) => item(`drv-${d.dir}`, `Use ${d.name} for games`, `${size(d.free)} free`, 'Add', 'drive', d.dir)),
      e.signedIn ? item('again', 'Sign in again', 'With the same account, when Microsoft stops confirming your licences', '', 'sign-in-again') : '',
      e.signedIn ? item('out', 'Sign out of downloads', 'To use another account. Installed games stay, but may not start until you sign in again', '', 'sign-out') : ''] : [];
    const o = S.originals, extra = !S.downloadsEnabled || !o.available ? ''
      : item('originals', 'Original Xbox games', o.on ? 'Their PC versions can be installed and played here' : 'Installs their PC versions, such as Morrowind. New, so not every game works',
        o.busy ? `${o.percent || 0}%` : o.on ? 'On' : 'Turn on', 'originals', '', o.on);
    const u = S.update, late = u.skipped && u.status !== 'ready' ? `Version ${u.skipped} did not start on this device. PassDeck waits for the one after it` : null;
    const [text, val] = {
      off: ['This copy was not set up by the installer, so it does not update itself', ''],
      idle: [late || 'New versions come from GitHub', 'Check now'],
      checking: ['Looking for a new version', 'Checking'],
      latest: ['You have the newest version', 'Check again'],
      available: [`Version ${u.version} is available`, 'Update'],
      downloading: [`Downloading version ${u.version}`, `${u.percent || 0}%`],
      preparing: [u.text ? `Version ${u.version}: ${u.text}` : `Getting version ${u.version} ready`, u.percent === null ? 'Almost there' : `${u.percent}%`],
      ready: [`Version ${u.version} is ready. It starts the next time you open PassDeck`, 'Restart now'],
      failed: [u.text, 'Try again'],
    }[u.status];
    return `<div class="sheet"><h1>Settings</h1>
      <h2>PassDeck</h2>
      ${item('update', `PassDeck ${u.current}`, text, val, u.status === 'off' ? 'none' : 'update', '', u.status === 'ready')}
      ${toggle('autoUpdate', 'Automatic updates', 'Downloads new versions of PassDeck by itself, never while you play')}
      ${u.notes && u.notes.text ? item('news', 'What’s new', `In version ${u.notes.version}`, 'Read', 'news') : ''}
      <h2>Cloud</h2>
      ${item('site', 'Open Xbox Cloud Gaming', 'Xbox’s own site, with everything it can stream', 'Open', 'xbox-site')}
      ${toggle('slowDownloads', 'Slow downloads while streaming', `Holds downloads to ${s.streamLimitMiB} MB/s so the stream stays sharp`)}
      ${toggle('microphone', 'Microphone in cloud games', 'For party and in-game voice chat')}
      ${toggle('hardwareVideo', 'Hardware video decoding', 'Saves battery. Turn it off if streams look broken. Applies after a restart')}
      ${item('cloud-out', 'Sign out of cloud play', 'Clears the Xbox sign-in kept on this device', '', 'cloud-out')}
      <h2>Downloads</h2>
      ${toggle('downloads', 'PC game downloads', 'Uses Nexus Launcher, an unofficial engine')}
      ${S.downloadsEnabled ? toggle('directPicture', 'Direct picture for installed games', 'Like Steam’s own games. Turn it off if a game stays black or looks wrong') : ''}
      ${downloads.join('')}
      ${extra}
      <h2>General</h2>
      ${item('region', 'Region', 'Decides which games are listed', regions.of(s.market || 'US'), 'go', 'welcome')}
      ${item('reload', 'Refresh all game lists', games.length ? `${games.length} in Game Pass${App.owned ? `, ${App.owned.length} owned` : ''}` : 'Not loaded', 'Refresh', 'reload')}
      ${item('quit', 'Close PassDeck', 'Unfinished downloads continue the next time you open it', '', 'quit')}</div>`;
  },
};
