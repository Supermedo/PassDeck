'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const CALLS = new Set([
  'boot', 'catalog', 'describe', 'media', 'store', 'store-search', 'store-open', 'owned', 'steam-add', 'steam-list', 'start-cancel', 'settings', 'cloud-open', 'cloud-sign-out', 'setup', 'browser-install',
  'sign-in', 'sign-in-cancel', 'sign-out', 'runtime-install', 'plan', 'install', 'download', 'play', 'stop', 'game-return', 'warning-read',
  'remove-preview', 'remove', 'library-add', 'library-default', 'engine-restart', 'originals-add', 'originals-remove', 'update-check', 'update-install', 'update-restart', 'shown', 'keyboard', 'quit',
]);
contextBridge.exposeInMainWorld('passdeck', {
  call: (name, payload) => (CALLS.has(name) ? ipcRenderer.invoke(`app:${name}`, payload) : Promise.reject(new Error('Unknown call'))),
  onState: (fn) => { ipcRenderer.on('state', (_e, state) => fn(state)); },
  onShopped: (fn) => { ipcRenderer.on('shopped', () => fn()); },
  onPad: (fn) => { ipcRenderer.on('pad', (_e, pad) => fn(pad)); },
  onNotice: (fn) => { ipcRenderer.on('notice', (_e, notice) => fn(notice)); },
});
