'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { install } = require('./helpers/electronStub');
install();
const electron = require('electron');

// Any method that is not listed does nothing.
const loose = (known) => new Proxy(known, { get: (t, k) => (k in t ? t[k] : () => undefined) });
class FakeContents extends EventEmitter {
  constructor() { super(); this.navigationHistory = loose({}); this.loads = []; this.files = 0; this.session = loose({ clearHostResolverCache: async () => {} }); }
  isDestroyed() { return false; }
  getURL() { return 'https://x.com/'; }
  loadURL(url) { this.loads.push(url); return Promise.resolve(); }
  loadFile() { this.files += 1; return Promise.resolve(); }
}
electron.app.configureHostResolver = () => {};
electron.session.fromPartition = () => loose({ getUserAgent: () => 'UA' });
electron.WebContentsView = class { constructor() { this.webContents = loose(new FakeContents()); return loose(this); } };
const { ViewManager } = require('../src/main/viewManager');
const { applyDnsSettings } = require('../src/main/dns');
const { defaultLinkFields, defaultSettings } = require('../src/main/store');

function open() {
  const link = { ...defaultLinkFields(), id: 'L1', name: 'L', url: 'https://x.com/', enabled: true, partition: 'p' };
  link.navigation = { ...link.navigation, blockAds: false };
  const store = { getState: () => ({ links: [link], settings: defaultSettings(), ui: {}, customCss: {} }) };
  const contentView = loose({ children: [] });
  const vm = new ViewManager({ mainWindow: loose({ contentView, isDestroyed: () => true }), store });
  return vm.ensureView('L1').webContents;
}

// What Chromium really sends: the failure, then "finished" for its own empty error page.
function failOnce(wc) {
  wc.emit('did-fail-load', {}, -105, 'ERR_NAME_NOT_RESOLVED', 'https://x.com/', true);
  wc.emit('did-finish-load');
}

test('a failed first load is retried once, then shows the error page', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  applyDnsSettings({ dnsProvider: 'system' });
  const wc = open();
  failOnce(wc);
  t.mock.timers.tick(1000);
  assert.equal(wc.loads.length, 2);
  failOnce(wc);
  t.mock.timers.tick(1000);
  assert.equal(wc.loads.length, 2);
  assert.equal(wc.files, 1);
});

test('while the own DNS server starts, it keeps trying; a loaded page is left alone', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  applyDnsSettings({ dnsProvider: 'custom', dnsCustomServer: 'https://dns.example.com/dns-query' });
  const wc = open();
  for (let i = 0; i < 5; i++) { failOnce(wc); t.mock.timers.tick(1000); }
  assert.equal(wc.loads.length, 6);
  assert.equal(wc.files, 0);
  wc.emit('did-navigate');
  wc.emit('did-finish-load');
  t.mock.timers.tick(5000);
  assert.equal(wc.loads.length, 6);
});
