'use strict';
// Runs isolated from Xbox's page. Adds a menu to leave a game (hold View + Menu, or the button on
// screen), the Steam keyboard for every text field, and a stick-driven mouse. The store and the
// sign-in pages have no controller support at all, so there the left stick, A, B and Y drive it.
// Xbox's cloud gaming pages use those buttons themselves, so there it is the right stick and RT,
// and never during a stream.
const { ipcRenderer, webFrame } = require('electron');

const TOP = window === window.top; // frames inside a page only get the keyboard
const FROM_STEAM = process.argv.includes('--passdeck-from-steam'); // the game's own Steam entry started it
const HOLD_MS = 900;
const onXbox = /(^|\.)xbox\.com$/.test(location.hostname);
let onPlay = false; // Xbox's cloud gaming pages; checked again as the site changes pages by itself
const look = () => { onPlay = onXbox && (location.hostname.startsWith('play.') || /^\/(auth|[a-z]{2}-[a-z]{2}\/play)(\/|$)/i.test(location.pathname)); };
look();
let ui = null, holdStart = 0, last = performance.now(), hideAt = 0, exitUntil = 0;
let x = innerWidth / 2, y = innerHeight / 2, wasClick = false, wasB = false, wasKeyboard = false;
let streaming = false, streamed = false, idle = 0, checkAt = 0, shown = false, covered = null;
let menu = null; // {at, held} while open over a running stream, {closing} until the buttons are up again

// The game must not react to buttons that are meant for the menu. And when Chromium misses the controller
// in use, the page gets it from PassDeck, in place of the others like it. This runs in the page's own world.
let own = null;
if (TOP) ipcRenderer.on('pad', (_event, pad) => {
  own = pad && { axes: pad.axes, buttons: pad.buttons.map((value) => ({ pressed: value > 0.12, value })) };
  if (onXbox) dispatchEvent(new CustomEvent('passdeck-pad', { detail: JSON.stringify(pad) }));
});
if (TOP && onXbox) {
  webFrame.executeJavaScript(`(() => {
    const chromium = Navigator.prototype.getGamepads;
    let quiet = false, own = null, ids = [];
    const still = { type: 'dual-rumble', effects: ['dual-rumble'], playEffect: async () => 'complete', reset: async () => 'complete' };
    addEventListener('passdeck-pad', (e) => {
      const pad = JSON.parse(e.detail), before = own;
      if (pad) ids = pad.ids;
      own = pad && { id: 'Xbox 360 Controller (STANDARD GAMEPAD Vendor: 045e Product: 028e)', index: 0, connected: true, mapping: 'standard',
        timestamp: performance.now(), vibrationActuator: still, axes: pad.axes, buttons: pad.buttons.map((value) => ({ pressed: value > 0.12, touched: value > 0, value })) };
      if (own) own.index = place(others());
      if (!own === !before) return;
      const change = new Event(own ? 'gamepadconnected' : 'gamepaddisconnected');
      change.gamepad = own || { ...before, connected: false };
      dispatchEvent(change);
    });
    const twin = (p) => { const id = /Vendor: (\\w+) Product: (\\w+)/.exec(p.id); return !!id && ids.includes(id[1] + ':' + id[2]); };
    // Chromium mixes them up in what it announces too.
    for (const name of ['gamepadconnected', 'gamepaddisconnected']) addEventListener(name, (e) => { if (own && e.isTrusted && twin(e.gamepad)) e.stopImmediatePropagation(); }, true);
    const others = () => Array.from(chromium.call(navigator), (p) => (p && !twin(p) ? p : null));
    const place = (pads) => { const free = pads.indexOf(null); return free < 0 ? pads.length : free; };
    const real = function () {
      if (!own) return chromium.call(this);
      const pads = others();
      pads[own.index] = own;
      return pads;
    };
    addEventListener('passdeck-menu-open', () => { quiet = true; });
    addEventListener('passdeck-menu-closed', () => { quiet = false; });
    Navigator.prototype.getGamepads = function getGamepads() {
      const pads = real.call(this);
      return !quiet ? pads : Array.from(pads, (p) => p && { id: p.id, index: p.index, connected: p.connected, mapping: p.mapping, timestamp: p.timestamp,
        vibrationActuator: p.vibrationActuator, axes: p.axes.map(() => 0), buttons: p.buttons.map(() => ({ pressed: false, touched: false, value: 0 })) });
    };
  })()`).catch(() => {});
}

function mount() {
  if (ui || !document.documentElement) return;
  const host = document.createElement('div');
  host.style.cssText = 'all:initial;position:fixed;inset:0;width:100%;height:100%;border:0;padding:0;background:none;overflow:hidden;z-index:2147483647;pointer-events:none';
  host.popover = 'manual';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>
    *{box-sizing:border-box;font-family:"Noto Sans","Segoe UI",sans-serif}
    .hint{position:absolute;left:50%;top:18px;transform:translate(-50%,-16px);opacity:0;transition:opacity .2s,transform .2s;
      font-weight:600;font-size:18px;line-height:1.3;color:#fff;background:#121416;border-radius:12px;padding:14px 20px;overflow:hidden}
    .hint.on{opacity:1;transform:translate(-50%,0)}
    .key{display:inline-grid;place-items:center;width:36px;height:28px;margin:0 2px;border-radius:14px;background:#fff;color:#121416;vertical-align:middle}
    .key svg{width:20px;height:20px}
    .bar{position:absolute;left:0;bottom:0;height:4px;width:100%;background:#6cc04a;transform-origin:left;transform:scaleX(0)}
    .cur{position:absolute;left:0;top:0;width:28px;height:28px;display:none}
    button{all:unset;box-sizing:border-box;cursor:pointer;pointer-events:auto;color:#fff;font-family:"Noto Sans","Segoe UI",sans-serif}
    .exit{position:absolute;left:20px;bottom:20px;display:none;align-items:center;height:52px;padding:0 22px;border-radius:26px;background:#121416;border:2px solid rgba(255,255,255,.35);font-weight:700;font-size:18px}
    .menu{position:absolute;inset:0;display:none;place-items:center;background:rgba(5,6,7,.78);pointer-events:auto}
    .menu.on{display:grid}
    .box{width:min(560px,90vw);padding:30px;border-radius:18px;background:#1b1d20}
    h2{margin:0 0 20px;font-size:28px;line-height:1.2;color:#fff}
    .menu button{display:block;width:100%;margin-top:12px;padding:16px 24px;border-radius:14px;background:#2a2d31;font-weight:700;font-size:22px;line-height:1.25}
    .menu small{display:block;margin-top:2px;font-weight:500;font-size:17px;color:#b4b9bf}
    .menu button.at{outline:4px solid #fff;outline-offset:3px}
    .menu .bad{color:#ff8a7a}
    @media (prefers-reduced-motion:reduce){.hint{transition:none}}
  </style><button class="exit"></button><div class="hint"><span></span><div class="bar"></div></div>
  <div class="menu"><div class="box" role="dialog" aria-modal="true"><h2>The game is still running</h2>
    <button data-do="resume">Back to the game</button>
    <button data-do="keyboard">Steam keyboard<small>Types into the game</small></button>
    <button data-do="hub" class="bad">Exit to PassDeck<small>Save in the game first</small></button>
    ${FROM_STEAM ? '<button data-do="steam" class="bad">Exit to Steam<small>Save in the game first</small></button>' : ''}</div></div>
  <svg class="cur" viewBox="0 0 24 24"><path d="M4 2l15 11-7 1-4 7z" fill="#fff" stroke="#000" stroke-width="1.5"/></svg>`;
  const get = (q) => root.querySelector(q);
  document.documentElement.appendChild(host);
  host.showPopover();
  ui = { host, hint: get('.hint'), text: get('.hint span'), bar: get('.bar'), cur: get('.cur'), exit: get('.exit'), menu: get('.menu'), items: [...root.querySelectorAll('.menu button')] };
  ui.exit.addEventListener('click', (e) => { if (e.isTrusted) { if (streaming) openMenu(); else leave(true); } });
  ui.items.forEach((b, i) => b.addEventListener('click', (e) => { if (e.isTrusted && menu && !menu.closing) { menu.at = i; choose(); } }));
}
// The symbols on the two buttons, for {view} and {menu} in a text.
const KEYS = {
  '{view}': '<path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round" d="M15.500 8.500V4.200h-12v11h4.300M8.500 8.800h12v11h-12z"/>',
  '{menu}': '<path fill="none" stroke="currentColor" stroke-width="2.800" stroke-linecap="round" d="M4 6h16M4 12h16M4 18h16"/>',
};
function hint(text, ms) {
  if (!ui) return;
  if (ui.said !== text) { // it is asked for on every frame while the buttons are held
    ui.said = text;
    ui.text.innerHTML = text.replace(/\{(view|menu)\}/g, (k) => `<b class="key" role="img" aria-label="${k === '{view}' ? 'View button' : 'Menu button'}"><svg viewBox="0 0 24 24">${KEYS[k]}</svg></b>`);
  }
  ui.hint.classList.add('on');
  hideAt = performance.now() + ms;
}
/** `stay`: PassDeck stays open, also when Steam started the game. */
const leave = (stay) => ipcRenderer.send('cloud:exit', stay);

// ---------------------------------------------------------------- the menu over a stream

function openMenu() {
  if (menu || !ui) return;
  menu = { at: 0, held: true };
  dispatchEvent(new Event('passdeck-menu-open'));
  ui.menu.classList.add('on');
  drawMenu();
}
const drawMenu = () => ui.items.forEach((b, i) => b.classList.toggle('at', i === menu.at));
function choose() {
  const what = ui.items[menu.at].dataset.do;
  if (what === 'hub' || what === 'steam') return leave(what === 'hub');
  closeMenu();
  if (what === 'keyboard') keyboard(null);
  return undefined;
}
function closeMenu() {
  ui.menu.classList.remove('on');
  menu = { closing: true }; // until every button is up again, so that the game does not get the last press
}
function driveMenu(pads, down) {
  const stick = pads.reduce((m, p) => (Math.abs(p.axes[1] || 0) > Math.abs(m) ? p.axes[1] : m), 0);
  const step = down(12) || stick < -0.55 ? -1 : down(13) || stick > 0.55 ? 1 : 0;
  const busy = !!step || [0, 1, 8, 9].some(down);
  if (menu.closing) { if (!busy) { menu = null; dispatchEvent(new Event('passdeck-menu-closed')); } return; }
  if (menu.held) { if (!busy) menu.held = false; return; } // one press, one step
  if (!busy) return;
  menu.held = true;
  if (step) { menu.at = (menu.at + step + ui.items.length) % ui.items.length; drawMenu(); } else if (down(0)) choose(); else if (down(1)) closeMenu();
}

// ---------------------------------------------------------------- the Steam keyboard

const TEXT = /^(text|search|email|password|tel|url|number)$/;
const editable = (el) => !!el && el.nodeType === 1 && !el.readOnly && !el.disabled && ((el.tagName === 'INPUT' && TEXT.test(el.type)) || el.tagName === 'TEXTAREA' || el.isContentEditable);
/** Steam's layouts: 0 one line, 1 several lines, 2 e-mail, 3 numbers. */
function layout(el) {
  if (el.tagName !== 'INPUT') return 1;
  if (el.type === 'email' || el.inputMode === 'email' || /username|email/.test(el.autocomplete)) return 2;
  return ['tel', 'number'].includes(el.type) || /numeric|tel|decimal/.test(el.inputMode) || el.autocomplete === 'one-time-code' ? 3 : 0;
}
let keyboardAt = -1000;
async function keyboard(el) {
  if (performance.now() - keyboardAt < 600) return; // a click also moves the focus
  keyboardAt = performance.now();
  // The place inside a frame says nothing about the place on screen.
  const r = el && TOP ? el.getBoundingClientRect() : { x: 0, y: 0, width: 1, height: 1 };
  const opened = await ipcRenderer.invoke('cloud:keyboard', { x: r.x, y: r.y, width: r.width, height: r.height, mode: el ? layout(el) : 0 });
  if (!opened) hint('Press the Steam button + X to open the keyboard.', 6000);
}
const focused = () => { let el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) el = el.shadowRoot.activeElement; return editable(el) ? el : null; };
addEventListener('click', (e) => { const el = e.composedPath()[0]; if (e.isTrusted && editable(el)) keyboard(el); }, true);
// During a stream, a text field only appears because the game asks for text. Sign-in pages put the cursor
// into their field themselves, on every step. Once per field there: closing the keyboard may bring the focus back.
const met = new WeakSet();
addEventListener('focusin', (e) => {
  const el = e.composedPath()[0];
  if (menu || !editable(el)) return;
  if (streaming) { keyboard(el); return; }
  if (!TOP || onXbox) return;
  setTimeout(() => { // the page may still be moving, or going on to another field
    const r = el.getBoundingClientRect();
    if (met.has(el) || focused() !== el || !r.width) return;
    met.add(el);
    x = r.x + r.width / 2; y = r.y + r.height / 2; // A would otherwise click beside it and take the cursor away
    keyboard(el);
  }, 400);
}, true);

// A finger on the screen brings up the way out during a stream; elsewhere it is always there.
addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') exitUntil = performance.now() + 4000; }, true);

// ---------------------------------------------------------------- every frame

const dead = (v) => (Math.abs(v) < 0.16 ? 0 : (v - Math.sign(v) * 0.16) / 0.84);

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(50, now - last); last = now;
  mount();
  const pads = [own, ...navigator.getGamepads()].filter(Boolean);
  const down = (i) => pads.some((p) => p.buttons[i] && p.buttons[i].pressed);
  if (menu) driveMenu(pads, down);
  else if (down(8) && down(9)) {
    holdStart ||= now;
    const t = Math.min(1, (now - holdStart) / HOLD_MS);
    hint(streaming ? 'Keep holding for the PassDeck menu' : 'Keep holding to go back to PassDeck', 250);
    if (ui) ui.bar.style.transform = `scaleX(${t})`;
    if (t === 1) { holdStart = 0; if (ui) ui.bar.style.transform = 'scaleX(0)'; if (streaming) openMenu(); else { leave(true); return; } }
  } else if (holdStart) { holdStart = 0; if (ui) ui.bar.style.transform = 'scaleX(0)'; }
  if (ui && hideAt && now > hideAt) { ui.hint.classList.remove('on'); hideAt = 0; }

  if (now > checkAt) { // a game stream is the only video fed by a live MediaStream
    checkAt = now + 500;
    look();
    // A dialog such as the checkout lies above everything else, so the pointer has to be raised over it.
    const dialog = [...document.querySelectorAll('dialog:modal')].pop() || null;
    if (ui && dialog !== covered) { covered = dialog; ui.host.hidePopover(); ui.host.showPopover(); }
    const before = streaming;
    streaming = onXbox && [...document.querySelectorAll('video')].some((v) => v.srcObject);
    if (streaming && !before) { hint('To exit the game or to type, hold the two small buttons {view} + {menu} together.', 7000); shown = false; }
    if (!streaming && menu && !menu.closing) closeMenu();
    // The player quit in Xbox's own menu, and Xbox has gone on to another page. While the address is
    // still the game's (play.xbox.com/stream/… or www.xbox.com/…/play/launch/…), it is only reconnecting.
    streamed ||= streaming;
    idle = streamed && !streaming && !/\/(stream|launch)(\/|$)/i.test(location.pathname) ? idle + 1 : 0;
    if (idle === 4) ipcRenderer.send('cloud:ended');
  }
  if (pads.length && !streaming && !menu) {
    const axis = (i) => pads.reduce((m, p) => (Math.abs(p.axes[i] || 0) > Math.abs(m) ? p.axes[i] : m), 0);
    const dx = dead(axis(onPlay ? 2 : 0)), dy = dead(axis(onPlay ? 3 : 1)), sy = onPlay ? 0 : dead(axis(3));
    if (dx || dy) {
      const speed = 0.95 * dt;
      x = Math.max(0, Math.min(innerWidth - 1, x + dx * Math.abs(dx) * speed));
      y = Math.max(0, Math.min(innerHeight - 1, y + dy * Math.abs(dy) * speed));
      ipcRenderer.send('cloud:pointer', { type: 'move', x, y });
    }
    if (sy) ipcRenderer.send('cloud:pointer', { type: 'scroll', x, y, dy: -sy * dt });
    if (dx || dy || !onPlay) shown = true;
    const click = shown && down(onPlay ? 7 : 0), b = !onPlay && down(1), k = !onPlay && down(3);
    if (click && !wasClick) ipcRenderer.send('cloud:pointer', { type: 'click', x, y });
    if (b && !wasB) ipcRenderer.send('cloud:pointer', { type: 'back', x, y });
    if (k && !wasKeyboard) keyboard(focused());
    wasClick = click; wasB = b; wasKeyboard = k;
  }
  if (ui) {
    ui.cur.style.display = shown && !streaming ? 'block' : 'none';
    ui.cur.style.transform = `translate(${x}px,${y}px)`;
    ui.exit.style.display = !menu && (!streaming || now < exitUntil) ? 'flex' : 'none';
    const label = streaming ? 'Menu' : 'Back to PassDeck';
    if (ui.exit.textContent !== label) ui.exit.textContent = label;
  }
}
if (TOP) {
  addEventListener('DOMContentLoaded', () => {
    mount();
    hint(onPlay ? 'Hold {view} + {menu} together to come back. Right stick and RT work as a mouse.'
      : 'Left stick points, A clicks, right stick scrolls. A on a text field opens the keyboard.', 7000);
  });
  requestAnimationFrame(frame);
}
