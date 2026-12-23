'use strict';
// Xbox Cloud Gaming and the Xbox store in the same window. This is Microsoft's own site in a
// sandboxed view with its own cookie jar; PassDeck never sees the password.
const path = require('node:path');
const { WebContentsView, session, powerSaveBlocker, ipcMain } = require('electron');

const PARTITION = 'persist:xbox';
// Top-level pages the view may visit: Xbox, Microsoft's sign-in and account pages,
// and the two other sign-ins that Microsoft's page offers.
const SIGN_IN = ['accounts.google.com', 'appleid.apple.com'];
const SITES = ['xbox.com', 'live.com', 'microsoft.com', 'microsoftonline.com', 'xboxlive.com', 'msauth.net'];
const PRODUCT = /^[A-Z0-9]{12}$/;

function hostAllowed(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (SIGN_IN.includes(u.hostname) || SITES.some((s) => u.hostname === s || u.hostname.endsWith(`.${s}`)));
  } catch { return false; }
}
const isXbox = (url) => { try { return /(^|\.)xbox\.com$/.test(new URL(url).hostname); } catch { return false; } };

function pageFor(section, id, title, locale) {
  if (!PRODUCT.test(id)) throw new Error('Unknown game');
  const slug = title.replace(/[™®©]/g, '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'game';
  return `https://www.xbox.com/${locale}/${section}/${slug}/${id}`;
}
const launchUrl = (...game) => pageFor('play/launch', ...game);
const storeUrl = (...game) => pageFor('games/store', ...game);

class Cloud {
  constructor({ window, settings, onOpen, onClose, onBlocked }) {
    Object.assign(this, { window, settings, onOpen, onClose, onBlocked });
    this.view = null;
    const ses = session.fromPartition(PARTITION);
    // Present as the Chromium this is; the site turns away unknown app tokens.
    ses.setUserAgent(ses.getUserAgent().replace(/\s(passdeck|electron)\/\S+/gi, ''));
    const allow = (permission, origin) => {
      if (!isXbox(origin)) return false;
      if (permission === 'media') return !!settings.get('microphone');
      return ['fullscreen', 'pointerLock', 'keyboardLock', 'clipboard-sanitized-write'].includes(permission);
    };
    ses.setPermissionRequestHandler((wc, permission, callback, details) => callback(
      allow(permission, details.requestingUrl || wc.getURL()) && !(details.mediaTypes || []).includes('video')));
    ses.setPermissionCheckHandler((wc, permission, origin) => allow(permission, origin));
    ses.on('will-download', (event) => event.preventDefault());
    ipcMain.on('cloud:exit', (event, stay) => { if (this.view && event.sender === this.view.webContents) this.close(null, stay === true); });
    // Quit in Xbox's own menu. Without a game of its own, the view was opened to look around, so it stays.
    ipcMain.on('cloud:ended', (event) => { if (this.view && this.id && event.sender === this.view.webContents) this.close(); });
    ipcMain.on('cloud:pointer', (event, input) => { if (this.view && event.sender === this.view.webContents) this.#pointer(input); });
    window.on('resize', () => this.#fit());
  }

  get active() { return !!this.view; }

  /** kind: 'game' streams, 'store' shows the page where the game can be bought. Without an id, the whole section. */
  open({ kind = 'game', id, title, locale, fromSteam = false }) {
    const store = kind === 'store';
    const url = id ? (store ? storeUrl : launchUrl)(id, title, locale) : `https://www.xbox.com/${locale}/${store ? 'games/browse' : 'play'}`;
    if (this.view) this.close();
    const view = new WebContentsView({ webPreferences: {
      partition: PARTITION, preload: path.join(__dirname, '..', 'cloud-preload.js'),
      sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false,
      nodeIntegrationInSubFrames: true, // only runs our preload there: the checkout's text fields are in a frame
      additionalArguments: fromSteam ? ['--passdeck-from-steam'] : [],
      autoplayPolicy: 'no-user-gesture-required', spellcheck: false } });
    view.setBackgroundColor('#0b0e0c');
    this.view = view;
    this.kind = kind;
    this.id = id || null;
    const wc = view.webContents;
    const guard = (event, target) => { if (!hostAllowed(target)) { event.preventDefault(); this.onBlocked(target); } };
    wc.on('will-navigate', (event) => { if (event.isMainFrame !== false) guard(event, event.url); });
    wc.on('will-redirect', (event) => { if (event.isMainFrame) guard(event, event.url); });
    wc.setWindowOpenHandler(({ url: target }) => {
      if (hostAllowed(target)) setImmediate(() => { if (this.view === view) wc.loadURL(target).catch(() => {}); });
      return { action: 'deny' };
    });
    wc.on('render-process-gone', (_e, info) => { if (this.view === view) this.close(`The stream stopped (${info.reason}).`); });
    wc.on('did-fail-load', (_e, code, text, _url, main) => {
      if (main && code !== -3 && this.view === view) this.close(`${store ? 'The Xbox store' : 'Xbox Cloud Gaming'} could not be opened (${text || code}).`);
    });
    wc.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'F10') { event.preventDefault(); this.close(); }
    });
    this.window.contentView.addChildView(view);
    this.#fit();
    wc.loadURL(url).catch(() => {});
    wc.focus();
    this.blocker = powerSaveBlocker.start('prevent-display-sleep');
    this.onOpen({ kind, id, title });
  }

  close(reason, stay = false) {
    const view = this.view;
    if (!view) return;
    this.view = null;
    if (this.blocker !== undefined) { powerSaveBlocker.stop(this.blocker); this.blocker = undefined; }
    if (!this.window.isDestroyed()) {
      this.window.contentView.removeChildView(view);
      this.window.webContents.focus();
    }
    view.webContents.close();
    this.onClose(reason, this.kind, stay);
  }

  #fit() {
    if (!this.view || this.window.isDestroyed()) return;
    const [width, height] = this.window.getContentSize();
    this.view.setBounds({ x: 0, y: 0, width, height });
  }

  /** Stick-driven mouse, for pages and pop-ups that ignore a controller. Our preload decides when. */
  #pointer(input) {
    const wc = this.view.webContents;
    const x = Math.round(input.x), y = Math.round(input.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    if (input.type === 'move') wc.sendInputEvent({ type: 'mouseMove', x, y });
    else if (input.type === 'click') {
      wc.sendInputEvent({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 });
    } else if (input.type === 'scroll') wc.sendInputEvent({ type: 'mouseWheel', x, y, deltaX: 0, deltaY: Math.round(input.dy) || 0 });
    else if (input.type === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
  }

  async signOut() {
    this.close();
    const ses = session.fromPartition(PARTITION);
    await ses.clearStorageData();
    await ses.clearCache();
  }
}

module.exports = { Cloud, launchUrl, storeUrl, hostAllowed };
