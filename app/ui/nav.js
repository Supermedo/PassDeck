'use strict';
// Controller, keyboard and focus movement.
const Nav = (() => {
  const REPEAT_FIRST = 360, REPEAT_NEXT = 95;
  const handlers = {};
  let armed = false, held = {}, blocked = () => false;

  function scope() {
    const modal = document.getElementById('modal');
    return modal.hidden ? document.getElementById('page') : modal;
  }
  /** On a page, the bar at the top belongs to it: "up" from the first row leads there. */
  const items = () => [...(document.getElementById('modal').hidden ? document.querySelectorAll('#top .f') : []), ...scope().querySelectorAll('.f')]
    .filter((e) => e.offsetParent !== null);

  /** Best candidate in a direction: same row for left/right, nearest row then column for up/down. */
  function pick(from, list, dir) {
    const a = from.getBoundingClientRect();
    const horizontal = dir === 'left' || dir === 'right';
    let best = null, score = Infinity;
    for (const el of list) {
      if (el === from) continue;
      const b = el.getBoundingClientRect();
      const ahead = { left: a.left - b.right, right: b.left - a.right, up: a.top - b.bottom, down: b.top - a.bottom }[dir];
      if (ahead < -6) continue;
      let s;
      if (horizontal) {
        const overlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlap <= Math.min(a.height, b.height) * 0.3) continue;
        s = ahead;
      } else {
        const off = Math.max(0, Math.max(a.left, b.left) - Math.min(a.right, b.right));
        const mid = Math.abs((a.left + a.right) / 2 - (b.left + b.right) / 2);
        s = ahead * 12 + off * 3 + mid * 0.5;
      }
      if (s < score) { score = s; best = el; }
    }
    return best;
  }

  function focus(el, smooth) {
    if (!el) return false;
    el.focus({ preventScroll: true });
    const calm = !smooth || matchMedia('(prefers-reduced-motion:reduce)').matches;
    el.scrollIntoView({ block: el.dataset.block || 'nearest', inline: 'center', behavior: calm ? 'instant' : 'smooth' });
    return true;
  }

  const scroller = () => scope().querySelector('#rows, .box') || scope();
  /** Read past: the focused control is above what is on screen now. */
  const passed = (el) => scroller().contains(el) && el.getBoundingClientRect().top < scroller().getBoundingClientRect().top - 4;

  function move(dir, repeating) {
    const list = items();
    const from = document.activeElement;
    if (!list.includes(from)) return focus(scope().querySelector('[data-first]') || list[0], false);
    const next = pick(from, list, dir);
    // Text below the last control is read by going on down, and left again by going up.
    if ((dir === 'down' && !next) || (dir === 'up' && passed(from))) return scroller().scrollBy({ top: dir === 'down' ? 240 : -240, behavior: repeating || matchMedia('(prefers-reduced-motion:reduce)').matches ? 'instant' : 'smooth' });
    if (dir === 'up' && (!next || next.closest('#top'))) {
      const far = scroller().contains(from) && scroller().scrollTop > 150;
      scroller().scrollTo({ top: 0, behavior: far && !repeating ? 'smooth' : 'instant' });
      if (far) return true; // back at the buttons first, then the tabs
    }
    return focus(next, !repeating);
  }

  const fire = (name, repeating) => {
    if (handlers.first && handlers.first(name, repeating)) return undefined;
    if (['left', 'right', 'up', 'down'].includes(name)) return move(name, repeating);
    if (repeating) return;
    if (name === 'a') { const el = document.activeElement; if (el && passed(el)) focus(el, true); else if (el && el.classList.contains('f')) el.click(); return; }
    if (handlers[name]) handlers[name]();
  };

  const MAP = { 0: 'a', 1: 'b', 2: 'x', 3: 'y', 4: 'lb', 5: 'rb', 9: 'menu', 12: 'up', 13: 'down', 14: 'left', 15: 'right' };
  let own = null; // from the main process, when Chromium misses the controller in use
  window.passdeck.onPad?.((pad) => { own = pad && { axes: pad.axes, buttons: pad.buttons.map((value) => ({ pressed: value > 0.5 })) }; });
  function read() {
    const on = new Set();
    for (const p of [own, ...navigator.getGamepads()]) {
      if (!p) continue;
      for (const [i, name] of Object.entries(MAP)) if (p.buttons[i] && p.buttons[i].pressed) on.add(name);
      const [x = 0, y = 0] = p.axes;
      if (Math.max(Math.abs(x), Math.abs(y)) > 0.55) on.add(Math.abs(x) > Math.abs(y) ? (x < 0 ? 'left' : 'right') : (y < 0 ? 'up' : 'down'));
    }
    return on;
  }
  function tick(now) {
    requestAnimationFrame(tick);
    const on = read();
    // After a stream or a game, wait until every button is released.
    if (blocked() || !document.hasFocus()) { armed = false; held = {}; return; }
    if (!armed) { if (!on.size) armed = true; return; }
    for (const name of on) {
      if (!held[name]) { held[name] = now + REPEAT_FIRST; fire(name, false); }
      else if (now >= held[name]) { held[name] = now + REPEAT_NEXT; fire(name, true); }
    }
    for (const name of Object.keys(held)) if (!on.has(name)) delete held[name];
  }

  const KEYS = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down', Enter: 'a', Escape: 'b', PageUp: 'lb', PageDown: 'rb', F2: 'x', F3: 'y' };
  addEventListener('keydown', (e) => {
    const name = KEYS[e.key];
    if (!name || blocked()) return;
    const typing = e.target.tagName === 'INPUT';
    if (typing && ['left', 'right'].includes(name)) return;
    if (typing && name === 'a') { e.preventDefault(); move('down'); return; }
    e.preventDefault();
    fire(name, e.repeat);
  });
  requestAnimationFrame(tick);
  return { on: (name, fn) => { handlers[name] = fn; }, focus, items, scope, pick, setBlocked: (fn) => { blocked = fn; } };
})();
