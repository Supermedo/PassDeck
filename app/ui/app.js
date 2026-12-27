'use strict';
// Drawing, moving between pages, and what every button does.
const $ = (id) => document.getElementById(id);
const TABS = [['home', 'Home'], ['mine', 'My games'], ['pass', 'Game Pass'], ['store', 'Store'], ['search', 'Search'], ['settings', 'Settings']];
const isTab = (page) => TABS.some(([k]) => k === page);

let stack = [{ page: 'home' }];
let drawn = null;             // {page, id, html} currently on screen
let onModal = null, modalReturn = null;
let leadId = null, loadingCatalog = false, loadingStore = false, account = null, begun = false;
const memory = {};            // last focused control per page

const here = () => stack[stack.length - 1];
const spot = () => here().page + (here().id || '');

async function call(name, payload) {
  const r = await window.passdeck.call(name, payload);
  if (!r.ok) throw Object.assign(new Error(r.message), { code: r.code });
  return r.value;
}
async function attempt(fn) { try { return await fn(); } catch (e) { say(e.message, 'bad'); return undefined; } }

function say(text, tone = 'info') {
  const el = document.createElement('div');
  el.className = `note ${tone}`;
  el.innerHTML = withKeys(text); // escapes everything else
  $('notices').append(el);
  while ($('notices').children.length > 3) $('notices').firstChild.remove();
  setTimeout(() => el.remove(), Math.max(tone === 'bad' ? 9000 : 5000, text.length * 75));
}

// ---------------------------------------------------------------- drawing

function paint(force) {
  if (!App.S) return;
  const { page, id } = here();
  App.id = id || null;
  document.body.dataset.page = page;
  if (page !== 'game') document.body.classList.remove('reading');
  drawChrome();
  const html = pages[page]();
  const stay = !!drawn && drawn.page === page && drawn.id === id;
  if (!force && stay && drawn.html === html) return;

  const root = $('page'), active = document.activeElement;
  const key = stay && root.contains(active) ? active.dataset.key : memory[spot()];
  const next = document.createElement('template');
  next.innerHTML = html;
  if (stay) morph(root, next.content); else { root.replaceChildren(next.content); root.scrollTop = 0; }
  drawn = { page, id, html };

  if (!onModal && !(stay && (root.contains(document.activeElement) || $('top').contains(document.activeElement)))) {
    const el = (key && root.querySelector(`[data-key="${CSS.escape(key)}"]`)) || root.querySelector('[data-first]') || root.querySelector('.f');
    if (el) Nav.focus(el, false);
  }
  if (page === 'home' || page === 'store') drawLead(true);
  if (page === 'game') backdrop(gameFor(id));
  if (page === 'start') backdrop(App.S.start);
  drawHints();
}

/** Changes only what differs, so covers, focus and scrolling survive a progress update. */
function morph(from, to) {
  const now = [...from.childNodes], want = [...to.childNodes];
  want.forEach((b, i) => {
    const a = now[i];
    if (!a) from.append(b);
    else if (a.nodeName !== b.nodeName || (a.dataset && a.dataset.key !== b.dataset.key)) a.replaceWith(b);
    else if (a.nodeType === Node.TEXT_NODE) { if (a.data !== b.data) a.data = b.data; } else if (a.nodeType === Node.ELEMENT_NODE) {
      for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
      for (const { name, value } of [...b.attributes]) if (a.getAttribute(name) !== value) a.setAttribute(name, value);
      morph(a, b);
    }
  });
  for (const extra of now.slice(want.length)) extra.remove();
}

function drawChrome() {
  const page = here().page;
  const base = stack.find((s) => isTab(s.page));
  const tab = isTab(page) ? page : page === 'setup' ? 'mine' : base && base.page;
  const strip = document.createElement('template');
  strip.innerHTML = ['welcome', 'start'].includes(page) ? '' : `<span class="key sq">LB</span>${TABS.map(([k, n]) =>
    `<button class="f" data-key="t-${k}" data-tab="${k}" ${k === tab ? 'aria-current="page"' : ''}>${icon(k)}<span>${n}</span></button>`).join('')}<span class="key sq">RB</span>`;
  morph($('tabs'), strip.content);
  const run = App.S.downloads.find((d) => d.status === 'running');
  $('activity').hidden = !run;
  if (run) {
    const t = transfer(run, gameFor(run.productId)), now = document.createElement('template');
    now.innerHTML = `<span>${icon('down')}${t.percent || t.state}</span>${bar(t.p, true)}`;
    morph($('activity'), now.content);
  }
  // An update that is ready has its button at the top, unless a download is shown there.
  $('update').hidden = !!run || App.S.update.status !== 'ready' || ['welcome', 'start'].includes(page);
  if (!$('update').innerHTML) $('update').innerHTML = `${icon('down')}Update`;
  $('clock').textContent = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function drawHints() {
  const el = document.activeElement;
  const g = !onModal && el && gameFor(el.dataset.game);
  const verb = g && { play: 'Play', cloud: 'Play from cloud', install: 'Install', originals: 'Install', downloads: 'See download', buy: 'See in store' }[routeOf(g).primary];
  const page = here().page;
  if (page === 'start') { $('hints').innerHTML = App.S.closing ? '' : '<span><b class="key">B</b>Cancel</span>'; return; }
  const list = [['A', el && el.tagName === 'INPUT' ? 'Keyboard' : 'Select']];
  if (onModal || stack.length > 1 || !['home', 'welcome'].includes(page)) list.push(['B', 'Back']);
  if (verb) list.push(['X', verb]);
  if (page === 'game' && !onModal) list.push([icon('more'), 'Details']);
  if (!onModal && !['search', 'welcome'].includes(page)) list.push(['Y', 'Search']);
  $('hints').innerHTML = list.map(([k, t]) => `<span><b class="key">${k}</b>${t}</span>`).join('');
}

let backdropTimer = null;
function backdrop(g) {
  const url = g && g.hero ? pic(g.hero, 1280, 720) : '';
  clearTimeout(backdropTimer);
  backdropTimer = setTimeout(() => {
    const [a, b] = $('backdrop').children;
    const on = a.classList.contains('on') ? a : b, off = on === a ? b : a;
    if (on.classList.contains('on') && on.dataset.url === url) return;
    off.dataset.url = url;
    if (here().page === 'game') on.classList.remove('on'); // not the last game's picture behind this one's name
    if (!url) { on.classList.remove('on'); return; }
    off.onload = () => { if (off.dataset.url === url) { off.classList.add('on'); on.classList.remove('on'); } };
    off.src = url;
  }, 160);
}

function drawLead(force) {
  const el = document.activeElement;
  const g = (el && gameFor(el.dataset.game)) || gameFor(leadId);
  if (!g || !$('lead') || (!force && leadId === g.id)) return;
  leadId = g.id;
  const r = routeOf(g);
  $('lead').innerHTML = `<h1>${esc(g.title)}</h1><div class="meta">${g.pass ? '<span class="tag">Game Pass</span>' : ''}${g.owned ? '<span class="tag plain">Owned</span>' : ''}<span>${esc(g.publisher)}</span><span>${esc(genreName(g.categories[0] || ''))}</span></div>
    <p class="route">${icon({ play: 'play', cloud: 'cloud', buy: 'store' }[r.primary] || 'down')}${esc(r.note)}${r.progress === null ? '' : `<b>${Math.floor(r.progress * 100)}%</b>`}${(g.shop || here().page === 'store') && !g.owned ? `<span class="price">${cost(g)}</span>` : ''}</p>`;
  backdrop(g);
}

// ---------------------------------------------------------------- moving between pages

function remember() { const el = document.activeElement; if (el && $('page').contains(el) && el.dataset.key) memory[spot()] = el.dataset.key; }
function go(page, id) {
  remember();
  delete memory[page + (id || '')];
  stack.push({ page, id });
  paint(true);
  if (page === 'game') loadDetails(id);
  if (page === 'setup') attempt(() => call('setup'));
  if (page === 'genre') loadGenre(id);
}
const show = (section) => { App.section = section; tab('mine'); Nav.focus($('page').querySelector(`[data-key=p-${section}]`), false); };
function tab(page) { remember(); stack = [{ page }]; paint(true); if (page === 'settings') attempt(() => call('setup')); }
function back() {
  if (onModal) return onModal.back ? onModal.back() : closeModal();
  if (here().page === 'welcome' && !App.S.settings.noticeAccepted) return undefined;
  if (here().page === 'start') return App.S.closing ? undefined : cancelStart();
  if (stack.length > 1) { stack.pop(); return paint(true); }
  return here().page === 'home' ? undefined : tab('home');
}
async function loadDetails(id) {
  loadMedia(id);
  if (App.text[id] !== undefined) return;
  try { App.text[id] = (await call('describe', { id })).description; } catch { /* the page works without it */ }
  if (here().id === id) paint();
}

async function loadMedia(id) {
  const g = gameFor(id);
  if (!g || App.media[g.id] !== undefined) return;
  App.media[g.id] = null;
  if (here().id === id) paint();
  try { App.media[g.id] = await call('media', { ids: [g.id, ...g.ids] }); } catch { App.media[g.id] = undefined; } // asked for again next time
  if (here().id === id) paint();
}

/** Trailers and photos over the whole screen. Left and right step through all of them. */
function viewMedia(at) {
  const g = gameFor(here().id), list = mediaList(App.media[g.id]);
  if (!list[at]) return;
  const width = Math.min(1920, Math.max(1280, Math.round(innerWidth * devicePixelRatio))), full = (x) => `${x.video ? x.image : x.url}?w=${width}&q=88`;
  const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  let video = null, unload = null;
  const box = $('modal'), part = (name) => box.querySelector(`.${name}`);
  const stop = () => { const old = video; video = null; if (old) { old.pause(); unload(); } }; // or it goes on in the background
  const status = (text) => { part('state').textContent = text; };
  const keys = () => { part('do').innerHTML = `${video ? `<span><b class="key">A</b>${video.paused ? 'Play' : 'Pause'}</span>` : ''}${list.length > 1 ? '<span><b class="key sq">LB</b><b class="key sq">RB</b>Previous, next</span>' : ''}<span><b class="key">B</b>Close</span>`; };
  const draw = () => {
    stop();
    const x = list[at], el = document.createElement(x.video ? 'video' : 'img');
    status(x.video ? 'Loading' : '');
    if (x.video) {
      video = el;
      if (x.image) el.poster = full(x);
      el.onplaying = () => { if (video === el) { status(''); keys(); } };
      el.onwaiting = () => { if (video === el) status('Loading'); };
      el.onpause = () => { if (video === el) { status(el.ended ? '' : 'Paused'); keys(); } };
      el.ontimeupdate = () => { if (video !== el || !(el.duration > 0)) return; part('bar').firstElementChild.style.transform = `scaleX(${(el.currentTime / el.duration).toFixed(3)})`; part('time').textContent = `${clock(el.currentTime)} / ${clock(el.duration)}`; };
      const failed = () => { if (video === el) status(App.S.online === false ? 'Connect to the internet to watch this trailer.' : 'This trailer cannot be played right now.'); };
      el.onerror = failed;
      unload = Trailer.load(el, x.url, innerHeight * devicePixelRatio > 900 ? 1080 : 720, failed);
      el.play().catch(() => {}); // `failed` tells
    } else { el.alt = x.text; el.onerror = () => status('This photo could not be loaded.'); el.src = full(x); }
    part('stage').replaceChildren(el);
    part('view').classList.toggle('film', !!x.video);
    part('what').textContent = x.video ? x.title : g.title;
    part('count').textContent = `${at + 1} of ${list.length}`;
    part('time').textContent = ''; part('bar').firstElementChild.style.transform = 'scaleX(0)';
    part('prev').hidden = at === 0; part('next').hidden = at === list.length - 1;
    keys();
    modalReturn = `md-${at}`;
    const after = list[at + 1];
    if (after && !after.video) new Image().src = full(after);
  };
  const turn = (by) => { if (list[at + by]) { at += by; draw(); } };
  const press = () => { if (video) { if (video.ended) draw(); else if (video.paused) video.play().catch(() => {}); else video.pause(); } };
  openModal('', { prev: () => turn(-1), next: () => turn(1), press, close: closeModal,
    pause: () => video && video.pause(), leave: () => { stop(); box.className = ''; },
    keys: (name, again) => {
      if (name === 'b') return false;
      if (['left', 'lb'].includes(name)) turn(-1); else if (['right', 'rb'].includes(name)) turn(1); else if (name === 'a' && !again) press();
      return true;
    } });
  box.className = 'viewer';
  box.innerHTML = `<div class="view" role="dialog" aria-modal="true" aria-label="${esc(g.title)}" tabindex="-1">
    <button class="f stage" tabindex="-1" data-modal="press"></button><p class="state" role="status"></p>
    <button class="f turn prev" tabindex="-1" data-modal="prev" aria-label="Previous">${icon('next')}</button><button class="f turn next" tabindex="-1" data-modal="next" aria-label="Next">${icon('next')}</button>
    <button class="f shut" tabindex="-1" data-modal="close" aria-label="Close">${icon('cancel')}</button>
    <div class="under"><span class="bar"><b></b></span><div class="line"><b class="what"></b><span class="time"></span><span class="count"></span><span class="do"></span></div></div></div>`;
  part('view').focus();
  draw();
}

function openModal(html, handlers) {
  if (onModal && onModal.leave) onModal.leave();
  if (!onModal) modalReturn = document.activeElement && document.activeElement.dataset.key;
  onModal = handlers;
  $('modal').innerHTML = `<div class="box" role="dialog" aria-modal="true">${html}</div>`;
  $('modal').hidden = false;
  Nav.focus($('modal').querySelector('[data-first]') || $('modal').querySelector('.f'), false);
  drawHints();
}
function closeModal() {
  if (!onModal) return;
  if (onModal.leave) onModal.leave();
  onModal = null;
  $('modal').hidden = true;
  $('modal').innerHTML = '';
  const el = modalReturn && $('page').querySelector(`[data-key="${CSS.escape(modalReturn)}"]`);
  if (el) Nav.focus(el, false);
  paint(true);
}
/** A list of choices: [{id, name, text?, bad?, on?, first?}]. */
function choose(title, text, options, pick) {
  openModal(`<h2>${esc(title)}</h2>${text ? `<p>${esc(text)}</p>` : ''}${options.map((o) =>
    `<button class="f item" ${o.first ? 'data-first' : ''} data-modal="pick" data-arg="${esc(o.id)}" ${o.on ? 'aria-checked="true"' : ''}><span class="grow ${o.bad ? 'bad' : ''}">${esc(o.name)}${o.text ? `<small>${esc(o.text)}</small>` : ''}</span></button>`).join('')}`,
  { pick: (id) => { closeModal(); pick(id); } });
}

// ---------------------------------------------------------------- games

function doAction(g, action) {
  const { installed } = routeOf(g);
  if (action === 'cloud') return attempt(() => call('cloud-open', { id: g.cloud.id, title: g.title }));
  if (action === 'play') return play(installed.id, g.id);
  if (action === 'install') return install(g);
  if (action === 'originals') return addOriginals(g);
  if (action === 'downloads') return show('downloads');
  if (['pause', 'resume', 'cancel'].includes(action)) return downloadAction(routeOf(g).download, action, g.title);
  if (action === 'buy') return attempt(() => call('store-open', { id: g.pc ? g.pc.id : g.id, title: g.title }));
  if (action === 'remove') return removeGame(installed);
  return undefined;
}
async function play(gameId, id, battleye) {
  if (App.S.saveWarning) { warned = null; showSaveWarning(); return; }
  if (!App.S.start) say('Starting. This can take a few minutes the first time. To exit it, hold the two small buttons {view} + {menu} together.');
  try { await call('play', { gameId, id, battleye }); } catch (error) {
    if (error.code !== 'BATTLEYE_INSTALL_CONFIRMATION') { if (error.code !== 'GAME_LAUNCH_CANCELLED') say(error.message, 'bad'); return; }
    choose('This game needs BattlEye', 'BattlEye is the game’s anti-cheat. The engine downloads its Linux version once, about 9 MB, from Lutris on GitHub.',
      [{ id: 'yes', name: 'Download and play', first: true }, { id: 'no', name: 'Not now' }], (p) => (p === 'yes' ? play(gameId, id, true) : App.S.start && cancelStart()));
  }
}
/** The engine starts no other game until a cloud-save problem has been read. */
let warned = null;
function showSaveWarning() {
  const w = App.S.saveWarning;
  if (!w || onModal || App.S.streaming || warned === w.id) return;
  warned = w.id;
  choose('Your cloud save needs attention', w.text, [{ id: 'ok', name: 'I have read this', first: true }],
    () => attempt(() => call('warning-read', w)));
}

/** PassDeck was called up over an installed game that still runs. */
let asked = false;
function showRunning() {
  const { over, session, start } = App.S;
  if (!over) { if (asked && onModal && onModal.running) closeModal(); asked = false; return; }
  if (asked || (onModal && onModal.running)) return;
  asked = true;
  const own = App.S.games.find((x) => session && x.id === session.gameId) || {}, g = gameFor(own.storeId) || gameFor(own.offerProductId);
  if (!start && g && !(here().page === 'game' && here().id === g.id)) { stack = [{ page: 'home' }, { page: 'game', id: g.id }]; paint(true); loadDetails(g.id); }
  const resume = (keyboard) => { closeModal(); attempt(() => call('game-return', { keyboard })); };
  const leave = async (stay) => { closeModal(); try { await call('stop', { stay }); } catch (e) { say(e.message, 'bad'); asked = false; showRunning(); } };
  const row = (act, name, small, first, bad) => `<button class="f item" ${first ? 'data-first' : ''} data-modal="${act}"><span class="grow ${bad ? 'bad' : ''}">${name}<small>${small}</small></span></button>`;
  openModal(`<h2>${esc((g || own).title || 'The game')} is still running</h2>
    ${row('resume', 'Back to the game', 'It may have gone on without you', true)}
    ${row('type', 'Steam keyboard', 'Goes back to the game and opens the keyboard there')}
    ${row('hub', 'Exit to PassDeck', 'Save in the game first. What is not saved is lost', false, true)}
    ${start ? row('steam', 'Exit to Steam', 'Save in the game first. What is not saved is lost', false, true) : ''}`,
  { running: true, back: () => resume(), resume: () => resume(), type: () => resume(true), hub: () => leave(true), steam: () => leave(false) });
  modalReturn = 'act-return'; // not "Exit game", which had the focus while the game started
}

const UNCONFIRMED = 'LIBRARY_UNAVAILABLE'; // see lib/account.js
async function install(g) {
  const e = App.S.engine;
  if (!(e.status === 'ready' && e.signedIn && e.runtime)) { say('Finish these steps once, then install any game.'); return go('setup'); }
  if (e.signingIn) return go('setup');
  const waiting = { close: closeModal };
  openModal(`<h2>${esc(g.title)}</h2><p>Checking your licence and the download.</p><button class="f btn" data-first data-modal="close">Cancel</button>`, waiting);
  let plan;
  try { plan = await call('plan', { id: g.pc.id }); } catch (error) {
    if (onModal !== waiting) return undefined;
    closeModal();
    if (error.code !== UNCONFIRMED) return say(error.message, 'bad');
    e.again = true; // the page is told a moment later
    say('Microsoft did not confirm your licences. Sign in once more with the same account, then install the game.', 'bad');
    return go('setup');
  }
  if (onModal !== waiting) return undefined; // cancelled meanwhile
  if (!plan.choices.length) { closeModal(); return say(plan.unavailable || 'This game cannot be installed on SteamOS yet.', 'bad'); }

  let choice = plan.choices[0], lib = plan.library || (plan.libraries[0] || {}).id;
  const draw = () => {
    const need = choice.installBytes || choice.downloadBytes || g.pc.bytes || 0;
    const fits = (l) => l.available && (l.free === null || !need || l.free > need * 1.02);
    const ok = plan.libraries.some((l) => l.id === lib && fits(l));
    const versions = plan.choices.length > 1 ? `<h3>Version</h3>${plan.choices.map((c) => `<button class="f item" data-modal="version" data-arg="${esc(c.contentId)}" aria-checked="${c === choice}"><span class="grow">${esc(c.title)}<small>${size(c.installBytes || c.downloadBytes)}</small></span></button>`).join('')}<h3>Place</h3>` : '';
    const places = plan.libraries.map((l) => `<button class="f item" data-modal="lib" data-arg="${esc(l.id)}" aria-checked="${l.id === lib}"><span class="grow">${esc(l.name)}<small>${!l.available ? 'Not connected' : l.free === null ? 'Free space unknown' : `${size(l.free)} free${fits(l) ? '' : ', not enough'}`}</small></span></button>`).join('');
    openModal(`<h2>Install ${esc(g.title)}</h2><p>${need ? `Needs ${size(need)}.` : 'The size is not listed for this game.'}${g.cloud ? ' You can stream it while it downloads.' : ''}</p>${versions}${places}
      <div class="acts"><button class="f btn go" data-first data-modal="ok" aria-disabled="${!ok}">${icon('down')}Install</button><button class="f btn" data-modal="close">Cancel</button></div>`, {
      close: closeModal,
      version: (id) => { choice = plan.choices.find((c) => c.contentId === id); draw(); },
      lib: (id) => { lib = id; draw(); },
      ok: () => {
        if (!ok) return say('There is not enough space there. Pick another place or remove a game.', 'bad');
        closeModal();
        return attempt(async () => {
          await call('install', { productId: g.pc.id, contentId: choice.contentId, market: plan.market, libraryId: lib });
          say(g.cloud ? `Installing ${g.title}. Play it from the cloud meanwhile.` : `Installing ${g.title}.`, 'good');
        });
      },
    });
  };
  return draw();
}

/** Original Xbox games need another engine. With `g`, its install goes on once that is here. */
function addOriginals(g) {
  if (App.S.originals.busy) return say('The engine for original Xbox games is on its way.');
  return choose('Install original Xbox games?', `PassDeck first downloads a changed version of its download engine, ${size(App.S.originals.size)}, from its page on GitHub. It then takes the place of the usual one. Playing these games on Linux is new, and only Morrowind has been tried so far. Saves of installed ones stay on this device. You can turn this off again in Settings.`,
    [{ id: 'yes', name: 'Download and turn on', first: true }, { id: 'no', name: 'Not now' }], (p) => p === 'yes' && attempt(async () => {
      const { later } = await call('originals-add');
      if (later) return say('Original Xbox games can be installed the next time you open PassDeck.', 'good');
      say('Original Xbox games can be installed now.', 'good');
      const now = g && gameFor(g.id);
      if (now && now.pc && !onModal && here().page === 'game' && here().id === g.id) install(now);
      return undefined;
    }));
}

function removeGame(own) {
  return attempt(async () => {
    const p = await call('remove-preview', { gameId: own.id });
    if (!p.deleteReview) return say('PassDeck cannot remove this one, because it has add-ons or was imported.', 'bad');
    return choose(`Uninstall ${own.title}?`, p.neverRan ? 'This deletes its files. It never ran on this device, so there are no saves here to lose.' : 'This deletes the installed files. Saves that are not in the cloud can be lost.',
      [{ id: 'no', name: 'Keep it', first: true }, { id: 'yes', name: 'Uninstall', bad: true }],
      (id) => id === 'yes' && attempt(async () => { await call('remove', { gameId: own.id, review: p.deleteReview }); say(`${own.title} was uninstalled.`, 'good'); }));
  });
}

function downloadAction(d, action, title) {
  const run = () => attempt(() => call('download', { id: d.id, action }));
  if (!d || action !== 'cancel') return d && run();
  return choose('Cancel this download?', `${title} stops downloading. What is already here is kept, so you can pick it up again.`,
    [{ id: 'no', name: 'Keep downloading', first: true }, { id: 'yes', name: 'Cancel download', bad: true }], (p) => p === 'yes' && run());
}
function downloadMenu(id) {
  const d = App.S.downloads.find((x) => x.id === id);
  if (!d) return;
  const g = gameFor(d.productId), can = Route.controlsOf(d);
  choose(g ? g.title : d.title, d.status === 'failed' ? d.error : '', [
    can.includes('resume') && { id: 'resume', name: 'Resume', first: true },
    g && g.cloud && { id: 'cloud', name: 'Play from cloud meanwhile', first: true },
    can.includes('pause') && { id: 'pause', name: 'Pause' },
    d.status === 'failed' && { id: 'dismiss', name: 'Remove from list' },
    can.includes('cancel') && { id: 'cancel', name: 'Cancel download', text: 'Keeps what is already downloaded, so you can pick it up again', bad: true },
    { id: 'none', name: 'Close' },
  ].filter(Boolean), (pick) => (pick === 'cloud' ? doAction(g, 'cloud') : pick !== 'none' && attempt(() => call('download', { id, action: pick }))));
}

// ---------------------------------------------------------------- buttons

const sure = (title, text, yes, fn) => choose(title, text, [{ id: 'no', name: 'Stay signed in', first: true }, { id: 'yes', name: yes }], (p) => p === 'yes' && attempt(fn));
const acts = {
  back,
  reload: () => { App.shelves = {}; loadCatalog(true); loadStore(true); if (App.S.engine.signedIn) loadOwned(true); },
  market: (c) => { App.market = c; paint(); Nav.focus($('page').querySelector('[data-key=start]'), true); },
  'welcome-done': () => attempt(async () => {
    App.S = await call('settings', { market: App.market || 'US', noticeAccepted: true });
    stack = [{ page: 'home' }]; App.pass = []; App.owned = null; App.store = null; App.extra = []; App.text = {}; App.media = {}; App.shelves = {}; index();
    paint(true);
    await loadCatalog();
    loadStore();
    loadOwned(App.S.engine.signedIn);
  }),
  'reload-store': () => { App.storeError = null; paint(); loadStore(true); },
  'reload-owned': () => loadOwned(true),
  tab,
  section: (k) => { App.section = k; App.mineGenre = ''; paint(); },
  'mine-genre': (c) => { App.mineGenre = c; paint(); },
  steam: () => addToSteam(gameFor(here().id)),
  media: (i) => viewMedia(Number(i)),
  'xbox-store': () => attempt(() => call('store-open', {})),
  show: (k) => { App.browse.show = k; paint(); },
  genre: (c) => { App.browse.genre = c; paint(); },
  'browse-genre': (c) => { Object.assign(App.browse, { genre: c, show: 'all' }); tab('pass'); Nav.focus($('page').querySelector('[data-first]'), false); },
  'store-genre': (c) => go('genre', c),
  'reload-genre': () => loadGenre(here().id),
  sort: () => { App.browse.sort = { popular: 'az', az: 'new', new: 'popular' }[App.browse.sort]; paint(); },
  do: (a) => doAction(gameFor(here().id), a),
  stop: () => attempt(() => call('stop')),
  resume: () => attempt(() => call('game-return')),
  go: (p) => { if (p === 'welcome') App.market = App.S.settings.market; go(p); },
  toggle: (k) => attempt(async () => { App.S = await call('settings', { [k]: !App.S.settings[k] }); paint(); }),
  download: downloadMenu,
  own: (id) => {
    const own = App.S.games.find((x) => x.id === id), g = gameFor(own.storeId) || gameFor(own.offerProductId);
    if (g) return go('game', g.id);
    return choose(own.title, '', [{ id: 'play', name: 'Play', first: true }, { id: 'remove', name: 'Uninstall', bad: true }], (p) => (p === 'play' ? play(own.id) : removeGame(own)));
  },
  'find-pc': () => { Object.assign(App.browse, { show: 'pc', genre: '' }); tab('pass'); },
  'xbox-site': () => attempt(() => call('cloud-open', {})),
  job: (name) => attempt(() => call(name)),
  'sign-in-again': () => { go('setup'); return acts['sign-in'](); },
  'sign-in': () => attempt(async () => {
    const again = App.S.engine.signedIn; // a new account is noticed by itself, see onState
    await call('sign-in');
    if (again) { say('Signed in again. You can install games now.', 'good'); loadOwned(true); }
  }),
  'cloud-out': () => sure('Sign out of cloud play?', '', 'Sign out', async () => { await call('cloud-sign-out'); say('Signed out of cloud play.', 'good'); }),
  'sign-out': () => sure('Sign out of downloads?', 'Installed games stay on this device.', 'Sign out', async () => { await call('sign-out'); App.owned = null; account = null; index(); paint(); Nav.focus($('page').querySelector('[data-key=set-setup]'), true); say('Signed out of downloads.', 'good'); }),
  lib: (id) => attempt(() => call('library-default', { id })),
  drive: (dir) => attempt(async () => { await call('library-add', { dir }); say('Drive added.', 'good'); }),
  update: () => {
    const { status, version } = App.S.update;
    if (status === 'ready') return offerRestart();
    if (status === 'available') return attempt(() => call('update-install'));
    if (['checking', 'downloading', 'preparing'].includes(status)) return say(version ? `PassDeck ${version} is on its way.` : 'Looking for a new version.');
    return attempt(async () => { await call('update-check'); if (App.S.update.status === 'latest') say(`PassDeck ${App.S.update.current} is the newest version.`, 'good'); });
  },
  originals: () => (App.S.originals.on && !App.S.originals.busy
    ? choose('Turn off original Xbox games?', 'PassDeck goes back to its usual download engine. Original Xbox games you installed stay on this device, but do not start until you turn this on again.',
      [{ id: 'no', name: 'Leave it on', first: true }, { id: 'yes', name: 'Turn off', bad: true }],
      (p) => p === 'yes' && attempt(async () => { await call('originals-remove'); say('Original Xbox games are turned off.', 'good'); }))
    : addOriginals()),
  news: () => choose(`New in PassDeck ${App.S.update.notes.version}`, App.S.update.notes.text, [{ id: 'ok', name: 'Close', first: true }], () => {}),
  quit: () => call('quit'),
};
function offerRestart() {
  const { version, notes } = App.S.update;
  choose(`PassDeck ${version} is ready`, notes && notes.version === version && notes.text ? notes.text : 'It takes a few seconds. Your settings, sign-ins and games stay as they are.', [
    { id: 'now', name: 'Restart PassDeck now', first: true, text: App.S.downloads.some((d) => d.status === 'running') ? 'Your download goes on afterwards' : '' },
    { id: 'later', name: 'Later', text: 'It starts the next time you open PassDeck' },
  ], (pick) => pick === 'now' && attempt(() => call('update-restart')));
}

async function type(el) {
  const r = el.getBoundingClientRect();
  if (!await call('keyboard', { x: r.x, y: r.y, width: r.width, height: r.height })) say('Press the Steam button + X to open the keyboard.');
}

document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-tab]');
  if (t && !onModal) return tab(t.dataset.tab);
  if (e.target.closest('#activity')) return show('downloads');
  const el = e.target.closest('.f');
  if (!el) return undefined;
  if (el.dataset.modal) return onModal && onModal[el.dataset.modal] && onModal[el.dataset.modal](el.dataset.arg);
  if (el.dataset.game) return go('game', el.dataset.game);
  if (el.dataset.act) return acts[el.dataset.act](el.dataset.arg);
  if (el.tagName === 'INPUT') return type(el);
  return undefined;
});
document.addEventListener('input', (e) => { if (e.target.dataset.key === 'find') { App.query = e.target.value; searchStore(); paint(); } });
document.addEventListener('focusin', () => { if (!App.S) return; drawHints(); if (['home', 'store'].includes(here().page)) drawLead(); });

document.addEventListener('visibilitychange', () => { if (document.hidden && onModal && onModal.pause) onModal.pause(); }); // a game covers PassDeck

// Text over a bright picture is hard to read, so the picture steps back while reading.
$('page').addEventListener('scroll', () => document.body.classList.toggle('reading', here().page === 'game' && $('page').scrollTop > 120), { passive: true });

function step(by) {
  if (onModal || ['welcome', 'start'].includes(here().page)) return;
  const at = Math.max(0, TABS.findIndex(([k]) => k === stack[0].page));
  tab(TABS[(at + by + TABS.length) % TABS.length][0]);
}
Nav.on('first', (name, again) => !!(onModal && onModal.keys && onModal.keys(name, again)));
Nav.on('b', back);
Nav.on('lb', () => step(-1));
Nav.on('rb', () => step(1));
Nav.on('y', () => { if (!onModal && !['welcome', 'start'].includes(here().page)) { tab('search'); type($('page').querySelector('.find')); } });
Nav.on('x', () => {
  const g = !onModal && document.activeElement && gameFor(document.activeElement.dataset.game);
  if (g && routeOf(g).primary !== 'none') doAction(g, routeOf(g).primary);
});
Nav.setBlocked(() => !App.S || App.S.streaming);

// ---------------------------------------------------------------- start

async function loadCatalog(force) {
  if (loadingCatalog) return;
  loadingCatalog = true;
  App.catalogError = null;
  if (!App.games.length) paint();
  try {
    const data = await call('catalog', { force });
    App.pass = data.games;
    App.rows = data.rows;
    index();
    if (data.stale) say('Could not reach Game Pass. Showing the last saved list.');
    else if (force) say(`${data.games.length} games loaded.`, 'good');
  } catch (e) {
    App.catalogError = e.message;
    if (App.games.length) say(e.message, 'bad');
  }
  loadingCatalog = false;
  paint(true);
}

async function loadStore(force) {
  if (loadingStore) return;
  loadingStore = true;
  try { App.store = await call('store', { force }); App.storeError = null; index(); } catch (e) { App.storeError = e.message; }
  loadingStore = false;
  paint();
}

/** One category of the store. Kept until PassDeck closes; a failed one is asked for again. */
async function loadGenre(name) {
  const old = App.shelves[name];
  if (old && !old.error) return;
  const shelf = App.shelves[name] = { busy: true };
  paint();
  try {
    const { games, rows } = await call('store', { genre: name });
    if (App.shelves[name] !== shelf) return; // another region meanwhile
    const known = new Set(App.extra.map((g) => g.id));
    App.extra.push(...games.filter((g) => !known.has(g.id)));
    App.shelves[name] = { rows };
    index();
  } catch (e) {
    if (App.shelves[name] !== shelf) return;
    App.shelves[name] = { error: e.message };
  }
  if (here().page === 'genre' && here().id === name) paint();
}

/** The saved list first, then what the engine confirms for the signed-in account. */
let ownedAgain = false;
async function loadOwned(fresh) {
  if (App.ownedBusy) { ownedAgain ||= fresh; return; }
  App.ownedBusy = true; App.ownedError = null;
  try {
    if (!App.owned) { App.owned = await call('owned'); index(); }
    paint();
    if (fresh) { App.owned = await call('owned', { fresh: true }) || App.owned; index(); }
  } catch (e) { App.ownedError = e.message; if (e.code !== UNCONFIRMED && here().page === 'mine' && App.section === 'owned') say(e.message, 'bad'); }
  App.ownedBusy = false;
  paint();
  if (ownedAgain) { ownedAgain = false; loadOwned(true); }
}

let searchTimer = null;
function searchStore() {
  clearTimeout(searchTimer);
  const query = App.query.trim();
  App.found.busy = query.length > 1;
  if (!App.found.busy) return;
  searchTimer = setTimeout(async () => {
    let games = [];
    try { games = await call('store-search', { query }); } catch { /* the games you have are still listed */ }
    if (App.query.trim() !== query) return; // typed on meanwhile
    const known = new Set(App.extra.map((g) => g.id));
    App.extra.push(...games.filter((g) => !known.has(g.id)));
    App.found = { query, ids: games.map((g) => g.id), busy: false };
    index();
    paint();
  }, 450);
}

async function addToSteam(g) {
  if (App.adding) return;
  App.adding = g.id; paint();
  try {
    const { cover } = await call('steam-add', { game: g });
    say(`${g.title} is in your Steam library, under Non-Steam. ${cover ? 'Its cover shows after you restart the device, because Steam looks for new pictures only when it starts.' : 'Its cover could not be downloaded. PassDeck tries again the next time you open it.'}`, 'good');
  } catch (e) { say(e.message, 'bad'); }
  App.adding = null; paint();
}

// ---------------------------------------------------------------- started from a game's own Steam entry

const cancelStart = () => { const { id } = App.S.start; begun = true; attempt(() => call('start-cancel')); stack = [{ page: 'home' }, { page: 'game', id }]; paint(true); loadDetails(id); };
/** Installed games need the engine; streams start at once. */
function continueStart() {
  const g = App.S.start, e = App.S.engine;
  if (!g || begun) return;
  const wait = App.S.downloadsEnabled && (!g.cloud || App.S.settings.onDevice.some((id) => g.ids.includes(id)));
  if (wait && (e.status === 'starting' || (e.status === 'ready' && e.backend !== 'ready'))) return;
  begun = true;
  const { primary } = routeOf(g);
  if (['play', 'cloud'].includes(primary)) return void doAction(g, primary);
  cancelStart();
  say(primary === 'install' ? 'This game is no longer installed.' : routeOf(g).note);
}

window.passdeck.onState((state) => {
  const before = App.S;
  App.S = state;
  if (before && before.start && !state.start && here().page === 'start') { stack = [{ page: 'home' }, { page: 'game', id: before.start.id }]; loadDetails(before.start.id); }
  const { signedIn, backend } = state.engine;
  if (before && before.engine.originals !== state.engine.originals) index(); // decides which games can be installed
  if (signedIn && backend === 'ready' && account !== state.engine.account) { account = state.engine.account; loadOwned(true); }
  if (before && !before.engine.again && state.engine.again && here().page !== 'setup') say('Microsoft wants you to sign in again before you can install games. Go to Settings > Download setup.', 'bad');
  if (before && before.update.status !== 'ready' && state.update.status === 'ready') say(`PassDeck ${state.update.version} is ready. It starts the next time you open PassDeck, or now with the Update button at the top.`, 'good');
  paint();
  continueStart();
  showRunning();
  showSaveWarning();
});
window.passdeck.onShopped(() => { if (App.S.engine.signedIn) loadOwned(true); });
window.passdeck.onNotice(({ text, tone }) => say(text, tone));
setInterval(() => App.S && drawChrome(), 20000);
(async () => {
  App.S = await call('boot');
  if (!(App.S.settings.market && App.S.settings.noticeAccepted)) { stack = [{ page: 'welcome' }]; paint(true); return call('shown'); }
  if (App.S.start) { stack = [{ page: 'start' }]; index(); }
  paint(true);
  call('shown');
  continueStart();
  await loadCatalog();
  loadStore();
  loadOwned(false);
  call('steam-list');
})();
