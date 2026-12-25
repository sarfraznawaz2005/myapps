'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { install } = require('./helpers/electronStub');
install();
const { app } = require('electron');
app.configureHostResolver = () => {};
const { applyDnsSettings, isDnsSettling, SETTLE_MS } = require('../src/main/dns');

test('DNS counts as starting only for a while, and only with an own server', () => {
  applyDnsSettings({ dnsProvider: 'system' });
  assert.equal(isDnsSettling(), false);
  applyDnsSettings({ dnsProvider: 'custom', dnsCustomServer: '' });
  assert.equal(isDnsSettling(), false);
  applyDnsSettings({ dnsProvider: 'custom', dnsCustomServer: 'https://dns.example.com/dns-query' });
  assert.equal(isDnsSettling(), true);
  assert.equal(isDnsSettling(Date.now() + SETTLE_MS + 1), false);
  applyDnsSettings({ dnsProvider: 'system' });
  assert.equal(isDnsSettling(), false);
});
