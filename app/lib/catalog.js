'use strict';
// Game Pass catalogue, and details of any other store game, from Microsoft's public feeds.
// No account is involved.
const fs = require('node:fs');
const path = require('node:path');

const SIGLS = {
  pc: 'fdd9e2a7-0fee-49f6-ad69-4354098401ff',
  cloud: '29a81209-df6f-41fd-a528-2ae6b91f719c',
  recent: '163cdff5-442e-4957-97f5-1050a3546511',
  popularPc: 'a884932a-f02b-40c8-a903-a008c23b1df1',
  popular: 'eab7757c-ff70-45af-bfa6-79d3cfb2bf81',
};
const BASE = 'https://catalog.gamepass.com';
const MAX_AGE = 12 * 3600 * 1000;
const SCHEMA = 11;
// Community list of which anti-cheats block Linux (MIT).
const ANTICHEAT = 'https://raw.githubusercontent.com/AreWeAntiCheatYet/AreWeAntiCheatYet/master/games.json';
const PRODUCT = /^[A-Z0-9]{12}$/;
// The package family of every Xbox and Xbox 360 game that Microsoft brought to newer devices.
const ORIGINAL = /^Xbox360BackwardCompatibil\./;

const DETAILS = 'https://displaycatalog.mp.microsoft.com/v7.0/products';
const TRAILERS = 'https://cdn.trailers.xboxservices.com/';

const HEADERS = { 'content-type': 'application/json', 'ms-cv': '0', 'calling-app-name': 'game-browser', 'calling-app-version': '1.0' };

function art(image) {
  const uri = image && (image.uri || image.URI || image.Uri || image.URL); // each feed spells it its own way
  if (!uri) return null;
  const url = uri.startsWith('//') ? `https:${uri}` : uri;
  return url.startsWith('https://store-images.s-microsoft.com/') ? url.split('?')[0] : null;
}

const EDITION = /\b(for (windows|pc|xbox( one| series x\|s)?)|windows( 10| 11)?( edition)?|pc( edition)?|console( edition)?|xbox (one|series x\|s)( edition)?|win(dows)? ?1[01]|game preview|cloud version)\b/g;
/** Same game, different store edition ("X" / "X for Windows"). Real editions (GOTY, Deluxe) stay apart. */
function titleKey(title) {
  // ™ must go before NFKD, which would spell it out as the letters "TM".
  return title.replace(/[™®©]/g, '').normalize('NFKD').toLowerCase().replace(/[\u0300-\u036f]/g, '')
    .replace(EDITION, ' ').replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, '');
}

/** Title without its store edition, for comparing with other sites' lists. */
const baseKey = (title) => titleKey(title.replace(/\s+-\s+((?!\s-\s).)*\b(edition|bundle)\s*$/i, '').replace(/\s*\((19|20)\d\d\)\s*$/, ''));

/** {title key: status} for the two statuses that matter here. */
const antiCheatIndex = (list) => Object.fromEntries((Array.isArray(list) ? list : [])
  .filter((x) => x && x.name && (x.status === 'Denied' || x.status === 'Broken')).map((x) => [baseKey(String(x.name)), x.status]));

/** Marks PC versions whose anti-cheat blocks Linux ("Denied") or has trouble there ("Broken", sometimes online only). */
function markAntiCheat(games, index) {
  for (const g of games) {
    if (!g.pc) continue;
    const s = Object.hasOwn(index, baseKey(g.title)) && index[baseKey(g.title)];
    if (s === 'Denied') g.pc.blocked = true;
    else if (s === 'Broken') g.pc.risky = true;
  }
  return games;
}

/** What anyone pays today, without Game Pass discounts. Null when the store lists no price. */
function priceOf({ msrp, anonymousDiscountPrice: sale } = {}) {
  if (!msrp || !(msrp.value >= 0) || !/^[A-Z]{3}$/.test(msrp.currencyCode)) return null;
  const now = sale && sale.value >= 0 && sale.value < msrp.value ? sale.value : msrp.value;
  return { now, full: msrp.value, currency: msrp.currencyCode };
}

/** Microsoft's list still names the old home of most trailers. Xbox's own pages use this one, with the same path. */
function trailer({ HLS, Caption, PreviewImage }) {
  const url = String(HLS || '').replace('https://cdn-dynmedia-1.microsoft.com/', `${TRAILERS}trailers/00000000-0000-0000-0000-000000000000/`);
  return url.startsWith(TRAILERS) ? { url, title: (Caption || '').trim() || 'Trailer', image: art(PreviewImage) } : null;
}

/** Trailers and photos of one store product. Many games list the same photos once per device: only the fullest set counts. */
function mediaOf(product) {
  const local = (product.LocalizedProperties || [])[0] || {}, sets = {};
  for (const image of local.Images || []) {
    if (image.ImagePurpose !== 'Screenshot' || image.Width < image.Height) continue;
    const [device, place] = (image.ImagePositionInfo || '/').split('/');
    (sets[device] ||= new Map()).set(art(image), { url: art(image), text: (image.Caption || '').trim(), place: Number(place) || 0 });
  }
  const best = Object.values(sets).sort((a, b) => b.size - a.size)[0] || new Map();
  const videos = new Map((local.CMSVideos || []).map(trailer).filter(Boolean).map((v) => [v.url, v]));
  return { videos: [...videos.values()].slice(0, 6),
    photos: [...best.values()].filter((p) => p.url).sort((a, b) => a.place - b.place).slice(0, 12).map(({ url, text }) => ({ url, text })) };
}

/** Stores use far-future dates such as 9998 when there is no real one. */
const releaseDate = (d) => (d && Number(d.slice(0, 4)) <= new Date().getFullYear() + 1 ? d : null);

function project(raw) {
  const alt = Object.fromEntries((raw.alternateIds || []).map((a) => [a.idType, a.id]));
  return {
    id: raw.StoreId,
    title: (raw.name || '').trim(),
    publisher: raw.publisherName || raw.developerName || '',
    poster: art(raw.posterImage) || art(raw.tileImage),
    hero: art(raw.heroImage) || art(raw.titledHeroArt),
    tile: art(raw.tileImage),
    categories: raw.categories || [],
    released: releaseDate(raw.releaseDate),
    age: raw.ratingAge || null,
    features: (raw.capabilities || []).map((c) => c.name).slice(0, 8),
    touch: !!raw.xCloudSupportsTouch,
    eaPlay: !!raw.isEAPlay,
    addOn: raw.productKind === 'DURABLE',
    pcBytes: raw.pcDownloadSizeInBytes || 0,
    consoleBytes: raw.consoleDownloadSizeInBytes || 0,
    xboxTitleId: alt.XBOXTITLEID || null,
    price: priceOf(raw.approximatePrices || {}),
    onPc: (raw.availablePlatforms || []).includes('PC'),
    streamable: raw.xCloudIsStreamable === true,
  };
}

/** The PC version of an original Xbox game. Only a special engine can start it, so it is kept apart from `pc`. Its size is unknown. */
const emulated = (p, onPc) => (onPc && !p.addOn && p.original ? { emulated: { id: p.id, bytes: 0 } } : {});

/** One store product as a game of its own, for games outside Game Pass. */
function single({ touch, addOn, pcBytes, consoleBytes, onPc, streamable, ...rest }) {
  return { ...rest, ...emulated({ ...rest, addOn }, onPc), ids: [rest.id], pc: onPc && !addOn && !rest.original ? { id: rest.id, bytes: pcBytes } : null, cloud: streamable ? { id: rest.id, touch } : null };
}

/** Joins the cloud and PC editions of a game into one entry. */
function merge(products, pcIds, cloudIds) {
  const pc = new Set(pcIds);
  const cloud = new Set(cloudIds);
  const games = [];
  const byTitleId = new Map();
  const byName = new Map();
  for (const p of products) {
    const key = titleKey(p.title) || p.id;
    const part = {
      pc: pc.has(p.id) && !p.addOn && !p.original ? { id: p.id, bytes: p.pcBytes } : null, // an add-on is no game by itself
      cloud: cloud.has(p.id) ? { id: p.id, touch: p.touch } : null,
    };
    if (!p.title || !(part.pc || part.cloud)) continue;
    let game = (p.xboxTitleId && byTitleId.get(p.xboxTitleId)) || byName.get(key);
    // Only join complementary editions: two PC (or two cloud) products are different games.
    if (game && ((part.pc && game.pc) || (part.cloud && game.cloud))) game = null;
    if (game) {
      game.pc ||= part.pc;
      game.cloud ||= part.cloud;
      game.ids.push(p.id);
      if (p.title.length < game.title.length) game.title = p.title; // drops "(PC)", "Console Edition"…
      for (const k of ['poster', 'hero', 'tile', 'publisher', 'released', 'age', 'price']) game[k] ||= p[k];
    } else {
      const { touch, addOn, pcBytes, consoleBytes, onPc, streamable, ...rest } = p;
      game = { ...rest, ...emulated(p, pc.has(p.id)), ...part, ids: [p.id] };
      games.push(game);
    }
    if (p.xboxTitleId) byTitleId.set(p.xboxTitleId, game);
    byName.set(key, game);
  }
  return games;
}

function rows(games, lists) {
  const index = new Map();
  for (const g of games) for (const id of g.ids) index.set(id, g.id);
  const pick = (ids) => [...new Set(ids.map((id) => index.get(id)).filter(Boolean))];
  return { recent: pick(lists.recent), popular: pick([...lists.popular, ...lists.popularPc]) };
}

class Catalog {
  constructor({ file, fetchFn = fetch, now = Date.now }) {
    this.file = file; this.fetch = fetchFn; this.now = now;
    this.data = null; this.loading = null;
  }

  async #json(url, init) {
    const response = await this.fetch(url, { ...init, signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`Game Pass catalogue answered ${response.status}`);
    return response.json();
  }

  async #list(id, market, language) {
    const body = await this.#json(`${BASE}/sigls/v2?id=${id}&language=${language}&market=${market}`);
    return body.slice(1).map((entry) => entry.id).filter((x) => PRODUCT.test(x));
  }

  async #hydrate(ids, market, language) {
    const ask = (Products, hydration) => this.#json(`${BASE}/v3/products?market=${market}&language=${language}&hydration=${hydration}`,
      { method: 'POST', headers: HEADERS, body: JSON.stringify({ Products }) });
    const chunks = [];
    for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200));
    const parts = await Promise.all(chunks.map((Products) => ask(Products, 'MobileLowAmber0')));
    const all = Object.assign({}, ...parts.map((p) => p.Products));
    const list = ids.map((id) => all[id]).filter(Boolean).map(project);
    // Original Xbox games stand out by a PC download of next to nothing. Only the fuller answer names their package.
    const tiny = list.filter((p) => p.pcBytes > 0 && p.pcBytes < p.consoleBytes / 100).map((p) => p.id);
    const more = tiny.length ? ((await ask(tiny, 'PCHome').catch(() => ({}))).Products || {}) : {};
    for (const p of list) if (more[p.id] && ORIGINAL.test(more[p.id].PackageFamilyName)) p.original = true;
    return list;
  }

  /** Details of any store games, in the order asked for. Add-ons and unknown ones are left out. */
  async products(ids, { market, language }) {
    const known = [...new Set(ids)].filter((id) => PRODUCT.test(id));
    if (!known.length) return [];
    const list = (await this.#hydrate(known, market, language)).filter((p) => p.title && !p.addOn);
    return markAntiCheat(list.map(single), (this.data && this.data.antiCheat) || {});
  }

  #read(market, language) {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (data.schema === SCHEMA && data.market === market && data.language === language) return data;
    } catch { /* no usable cache */ }
    return null;
  }

  /** Fresh cache first, then network, then a stale cache when offline. */
  async load({ market, language, force = false }) {
    const cached = this.#read(market, language);
    if (!force && cached && this.now() - cached.fetchedAt < MAX_AGE) return (this.data = cached);
    if (this.loading) await this.loading.catch(() => {});
    this.loading = this.#download(market, language);
    try { return (this.data = await this.loading); }
    catch (error) {
      if (cached) return (this.data = { ...cached, stale: true });
      throw error;
    } finally { this.loading = null; }
  }

  async #download(market, language) {
    const names = Object.keys(SIGLS);
    const lists = Object.fromEntries(await Promise.all(names.map(async (name) => {
      const list = this.#list(SIGLS[name], market, language);
      // Only the two main lists are essential.
      return [name, await (name === 'pc' || name === 'cloud' ? list : list.catch(() => []))];
    })));
    const ids = [...new Set([...lists.cloud, ...lists.pc])];
    const [products, antiCheat] = await Promise.all([this.#hydrate(ids, market, language), this.#json(ANTICHEAT).then(antiCheatIndex, () => ({}))]);
    const games = merge(products, lists.pc, lists.cloud);
    markAntiCheat(games, antiCheat);
    if (!games.length) throw new Error('Game Pass has no games listed for this region.');
    const data = { schema: SCHEMA, market, language, fetchedAt: this.now(), antiCheat, games, rows: rows(games, lists) };
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(data));
    fs.renameSync(`${this.file}.tmp`, this.file);
    return data;
  }

  /** Trailers and photos for the detail page, from whichever edition of the game has them. */
  async media(ids, { market, language }) {
    const known = [...new Set(ids)].filter((id) => PRODUCT.test(id)).slice(0, 8);
    if (!known.length) throw new Error('Unknown game');
    const body = await this.#json(`${DETAILS}?${new URLSearchParams({ bigIds: known.join(), market, languages: language, 'MS-CV': '0' })}`);
    const found = new Map((body.Products || []).map((p) => [p.ProductId, mediaOf(p)]));
    const all = known.map((id) => found.get(id)).filter(Boolean);
    return { videos: (all.find((m) => m.videos.length) || { videos: [] }).videos, photos: (all.find((m) => m.photos.length) || { photos: [] }).photos };
  }

  /** Long description for the detail page. */
  async describe(id, market, language) {
    if (!PRODUCT.test(id)) throw new Error('Unknown game');
    const body = await this.#json(`${BASE}/v3/products?market=${market}&language=${language}&hydration=PCHome`,
      { method: 'POST', headers: HEADERS, body: JSON.stringify({ Products: [id] }) });
    const p = body.Products && body.Products[id];
    return { description: (p && (p.ProductDescription || p.ProductDescriptionShort)) || '' };
  }
}

module.exports = { Catalog, merge, single, markAntiCheat, antiCheatIndex, titleKey, project, rows, art, mediaOf, PRODUCT };
