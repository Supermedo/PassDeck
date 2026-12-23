'use strict';
// What the Microsoft Store sells, from its public lists. Prices are shown here; buying happens on
// Microsoft's own page, so PassDeck never sees a payment.
const { PRODUCT } = require('./catalog');

const TOP = 'https://apps.microsoft.com/api/Reco/GetComputedProductsList';
const SEARCH = 'https://displaycatalog.mp.microsoft.com/v7.0/productFamilies/autosuggest'; // PC and console games
const LISTS = [['deals', 'Deal', 2], ['best', 'TopPaid', 2], ['free', 'TopFree', 1]]; // name here, name there, pages
const MAX_AGE = 3 * 3600 * 1000;

/** xbox.com has one page per region and language; others are sent to it by the site itself. */
const LOCALES = Object.fromEntries(('es-ar en-au de-at fr-be pt-br en-ca es-cl es-co cs-cz da-dk fi-fi fr-fr de-de el-gr en-hk hu-hu en-in en-ie he-il it-it ' +
  'ja-jp ko-kr es-mx nl-nl en-nz nb-no pl-pl pt-pt ar-sa en-sg sk-sk en-za es-es sv-se de-ch zh-tw tr-tr ar-ae en-gb en-us').split(' ').map((l) => [l.slice(3).toUpperCase(), l]));

/** Desktop programs have longer ids, which Xbox does not sell. */
const idsOf = (list) => (list || []).map((p) => String(p && (p.productId || p.ProductId)).toUpperCase()).filter((id) => PRODUCT.test(id));

class Store {
  constructor({ catalog, fetchFn = fetch, now = Date.now }) { Object.assign(this, { catalog, fetch: fetchFn, now }); this.cache = new Map(); }

  async #json(url, query) {
    const response = await this.fetch(`${url}?${new URLSearchParams(query)}`, { signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(`The store answered ${response.status}. Try again in a moment.`);
    return response.json();
  }

  /** The whole store, or one of Route.GENRES. @returns {{games:object[], rows:{deals:string[], best:string[], free:string[]}}} */
  async load({ market, language, force = false, genre = null }) {
    const slot = `${market} ${genre || ''}`, old = this.cache.get(slot);
    if (!force && old && this.now() - old.at < MAX_AGE) return old.data;
    const pages = LISTS.flatMap(([row, listName, count]) => Array.from({ length: count }, (_, i) => ({ row, listName, pgNo: i + 1 })));
    let failure = null;
    const found = await Promise.all(pages.map(async ({ row, listName, pgNo }) => {
      try {
        const body = await this.#json(TOP, { listName, pgNo, noItems: 24, filteredCategories: genre || 'AllProducts', mediaType: 'Games', gl: market, hl: language.toLowerCase(), exp: 0 });
        return [row, idsOf((body.productsList || []).filter((p) => p && p.isGame !== false))];
      } catch (error) { failure = error; return [row, []]; }
    }));
    const wanted = found.flatMap(([, ids]) => ids);
    if (!wanted.length) throw failure || new Error('The store lists no games for this region.');
    const games = (await this.catalog.products(wanted, { market, language })).filter((g) => g.poster || g.tile);
    const known = new Map(games.map((g) => [g.id, g]));
    const row = (name, keep) => [...new Set(found.filter(([r]) => r === name).flatMap(([, ids]) => ids))].filter((id) => known.has(id) && keep(known.get(id).price));
    const data = { games, rows: {
      deals: row('deals', (p) => p && p.now < p.full), best: row('best', (p) => p && p.now > 0), free: row('free', (p) => p && p.now === 0) } };
    this.cache.set(slot, { at: this.now(), data });
    return data;
  }

  async search(query, { market, language }) {
    const text = String(query).trim().slice(0, 100);
    if (text.length < 2) return [];
    const body = await this.#json(SEARCH, { query: text, market, languages: language, mediaType: 'games', productFamilyNames: 'Games', platformDependencyNames: 'windows.xbox,windows.desktop', topProducts: 25 });
    return this.catalog.products((body.Results || []).flatMap((r) => idsOf(r.Products)), { market, language });
  }
}

module.exports = { Store, idsOf, LOCALES };
