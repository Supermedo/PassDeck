'use strict';
// Games the signed-in account owns, as verified by the download engine. The list is kept in
// PassDeck's private folder so it is there at once next time, and deleted when you sign out.
const fs = require('node:fs');
const { art } = require('./catalog');
const { unconfirmed } = require('./account');

const BUSY = new Set(['PROFILE_BUSY', 'LIBRARY_PROFILE_BUSY', 'LIBRARY_CHANGED', 'LIBRARY_CURSOR_EXPIRED']);
const picture = (url) => art({ uri: typeof url === 'string' ? url : '' });

/** Every owned product the engine reports: [{productId, title, access: 'owned'|'bundle', …}]. */
async function read(request, wait = (ms) => new Promise((r) => setTimeout(r, ms))) {
  for (let attempt = 1; ; attempt++) {
    try {
      const all = [];
      for (let cursor = null, page = 0; page < 60 && (cursor || !page); page++) {
        const reply = await request('account-library', 'owned', cursor, page === 0, null);
        all.push(...(reply.products || []));
        cursor = reply.cursor || null;
      }
      const have = new Set(all.map((p) => p.productId));
      // A bundle whose games are listed themselves is only a wrapper around them.
      return all.filter((p) => !(p.ownedBundleRefs || []).some((id) => have.has(id)));
    } catch (error) {
      if (attempt >= (BUSY.has(error.code) ? 5 : unconfirmed(error) ? 2 : 1)) throw error;
      await wait(attempt * 1500); // the account is in use, the list changed while paging, or Microsoft did not answer
    }
  }
}

/** Joins the engine's answer with the store's details. The engine decides what is installable. */
function combine(products, details) {
  const known = new Map(details.map((g) => [g.id, g]));
  return products.filter((p) => p.title).map((p) => {
    const g = known.get(p.productId) || {
      id: p.productId, ids: [p.productId], title: p.title, publisher: p.publisher || '', categories: p.categories || [], features: [], released: null, age: null,
      eaPlay: false, xboxTitleId: p.xboxTitleId || null, price: null, poster: picture(p.posterUrl), hero: picture(p.heroUrl), tile: picture(p.squareUrl), pc: null, cloud: null };
    const pc = p.installability === 'unsupported' || g.original ? null : g.pc || (p.installability === 'supported' ? { id: p.productId, bytes: 0 } : null);
    return { ...g, pc, emulated: p.installability === 'unsupported' ? null : g.emulated || null, owned: true };
  });
}

class Owned {
  constructor({ file, catalog }) { Object.assign(this, { file, catalog }); this.data = null; }

  /** The saved list, if it is for this region. */
  saved(market) {
    if (!this.data) try { this.data = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* none yet */ }
    return this.data && this.data.market === market ? this.data.games : null;
  }

  async refresh(request, { market, language }) {
    const products = await read(request);
    const details = await this.catalog.products(products.map((p) => p.productId), { market, language }).catch(() => []);
    this.data = { market, games: combine(products, details) };
    fs.writeFileSync(`${this.file}.tmp`, JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(`${this.file}.tmp`, this.file);
    return this.data.games;
  }

  clear() { this.data = null; fs.rmSync(this.file, { force: true }); }
}

module.exports = { Owned, read, combine };
