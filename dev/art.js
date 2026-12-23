'use strict';
// Draws PassDeck's icon and its Steam artwork:  electron dev/art.js
// The motif is a fanned deck of game passes: tickets with a play symbol, a D-pad and buttons.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const W = 240, H = 336, R = 30, NOTCH = 19, CUT = 226; // one ticket; CUT is the height of the tear line
const mix = (a, b, t) => `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * t)).join()})`;
const DARK = [[20, 58, 28], [9, 28, 14]], LIT = [[168, 240, 96], [22, 138, 34]]; // top and bottom colour, far and near

const outline = `M${R} 0H${W - R}A${R} ${R} 0 0 1 ${W} ${R}V${CUT - NOTCH}A${NOTCH} ${NOTCH} 0 0 0 ${W} ${CUT + NOTCH}V${H - R}A${R} ${R} 0 0 1 ${W - R} ${H}H${R}A${R} ${R} 0 0 1 0 ${H - R}V${CUT + NOTCH}A${NOTCH} ${NOTCH} 0 0 0 0 ${CUT - NOTCH}V${R}A${R} ${R} 0 0 1 ${R} 0Z`;
let serial = 0;

/** A ticket, centred on 0,0. `near` runs from 0 (in the dark at the back) to 1 (the lit one in front). */
function ticket(near, detail = true) {
  const id = `t${serial++}`, faint = near > 0.8 ? 1 : (0.08 + near * 0.4).toFixed(2), ink = '#fff';
  return `<g transform="translate(${-W / 2} ${-H / 2})">
    <defs><linearGradient id="${id}" x1="0.1" y1="0" x2="0.75" y2="1"><stop offset="0" stop-color="${mix(DARK[0], LIT[0], near)}"/><stop offset="1" stop-color="${mix(DARK[1], LIT[1], near)}"/></linearGradient>
    <linearGradient id="${id}e" x1="0" y1="0" x2="0.6" y2="1"><stop offset="0" stop-color="#fff" stop-opacity="${(0.25 + near * 0.6).toFixed(2)}"/><stop offset="0.5" stop-color="#fff" stop-opacity="0.04"/></linearGradient></defs>
    <path d="${outline}" fill="#000" opacity="0.5" filter="url(#soft)" transform="translate(0 16)"/>
    <path d="${outline}" fill="url(#${id})"/><path d="${outline}" fill="none" stroke="url(#${id}e)" stroke-width="3"/>
    ${detail ? `<g opacity="${faint}"><path d="M${NOTCH + 14} ${CUT}H${W - NOTCH - 10}" stroke="${ink}" stroke-opacity="0.55" stroke-width="5" stroke-dasharray="1 13" stroke-linecap="round"/>
    <path d="M92 68v96l80-48z" fill="${ink}" stroke="${ink}" stroke-width="18" stroke-linejoin="round"/>
    <path d="M62 263v38M43 282h38" stroke="${ink}" stroke-width="14" stroke-linecap="round"/>
    <circle cx="166" cy="291" r="9.500" fill="${ink}"/><circle cx="192" cy="273" r="9.500" fill="${ink}"/></g>` : ''}</g>`;
}

/** Tickets on an arc around a point below them, the lit one last so that it lies on top. */
function fan(x, y, scale, { count = 5, step = 15, reach = 330, lean = 0 } = {}) {
  const half = (count - 1) / 2;
  const order = Array.from({ length: count }, (_, i) => i - half).sort((a, b) => Math.abs(b) - Math.abs(a));
  return `<g transform="translate(${x} ${y}) scale(${scale})">${order.map((n) => {
    const near = half ? 1 - Math.abs(n) / half : 1;
    return `<g transform="rotate(${n * step + lean} 0 ${reach}) scale(${n === 0 ? 1.08 : 1})">${ticket(n === 0 ? 1 : 0.08 + near * 0.55)}</g>`;
  }).join('')}</g>`;
}

const svg = (w, h, body, back = '') => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs><filter id="soft" x="-40%" y="-40%" width="180%" height="180%"><feGaussianBlur stdDeviation="16"/></filter>
  <radialGradient id="glow"><stop offset="0" stop-color="#5fe04a" stop-opacity="0.75"/><stop offset="0.45" stop-color="#1c8a2c" stop-opacity="0.35"/><stop offset="1" stop-color="#0a3314" stop-opacity="0"/></radialGradient>
  <linearGradient id="night" x1="0" y1="0" x2="0.4" y2="1"><stop offset="0" stop-color="#12261a"/><stop offset="1" stop-color="#070b09"/></linearGradient></defs>${back}${body}</svg>`;
const night = (w, h, gx, gy, gr) => `<rect width="${w}" height="${h}" fill="url(#night)"/><circle cx="${gx}" cy="${gy}" r="${gr}" fill="url(#glow)"/>`;
const word = (x, y, size, anchor = 'middle') => `<text x="${x}" y="${y}" text-anchor="${anchor}" font-family="Bahnschrift, 'Noto Sans', sans-serif" font-weight="700" font-size="${size}" letter-spacing="${-size * 0.015}" fill="#fff">PassDeck</text>`;

const pictures = {
  // At list size only the big shapes survive, so the icon has three tickets and no small print behind.
  'app/ui/icon.png': [512, 512, svg(512, 512, `<g clip-path="url(#tile)">${night(512, 512, 256, 250, 330)}<g transform="translate(256 262) scale(1.120)">
    <g transform="rotate(-19 0 300) translate(-14 8)">${ticket(0.3, false)}</g><g transform="rotate(19 0 300) translate(14 8)">${ticket(0.3, false)}</g>${ticket(1)}</g></g>`,
  '<clipPath id="tile"><rect width="512" height="512" rx="112"/></clipPath>')],
  'installer/deck/art/portrait.png': [600, 900, svg(600, 900, `${fan(300, 372, 1.150, { count: 5, step: 17, reach: 360 })}${word(300, 760, 118)}`, night(600, 900, 300, 350, 480))],
  'installer/deck/art/wide.png': [920, 430, svg(920, 430, `${fan(232, 222, 0.840, { count: 5, step: 14, reach: 340, lean: -3 })}${word(452, 248, 92, 'start')}`, night(920, 430, 232, 200, 400))],
  // Steam lays the logo over the lower left of the banner, so that side stays calm.
  'installer/deck/art/hero.png': [1920, 620, svg(1920, 620, fan(1300, 400, 1.500, { count: 13, step: 11, reach: 470, lean: 4 }), night(1920, 620, 1330, 330, 900))],
  'installer/deck/art/logo.png': [860, 260, svg(860, 260, `<g transform="translate(112 130) scale(0.640) rotate(-6)">${ticket(1)}</g>${word(222, 172, 134, 'start')}`)],
};

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  for (const [file, [w, h, source]] of Object.entries(pictures)) {
    const win = new BrowserWindow({ width: w + 40, height: h + 40, useContentSize: true, show: false, frame: false, transparent: true, webPreferences: { offscreen: true } });
    await win.loadURL(`data:text/html,${encodeURIComponent(`<style>*{margin:0}body{overflow:hidden}svg{display:block}</style>${source}`)}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    fs.writeFileSync(path.join(__dirname, '..', file), (await win.webContents.capturePage({ x: 0, y: 0, width: w, height: h })).resize({ width: w, height: h }).toPNG());
    win.destroy();
  }
  app.exit(0);
});
app.on('window-all-closed', () => {});
