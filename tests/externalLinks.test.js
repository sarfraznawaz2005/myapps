'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { browserUrlFor, siteOf } = require('../src/main/externalLinks');

const link = (url, nav = {}) => ({ url, navigation: { openExternal: true, allowedPopupHosts: [], ...nav } });
const fb = link('https://www.facebook.com/');

test('an unrelated site goes to the browser, only when the setting is on', () => {
  assert.equal(browserUrlFor(fb, 'https://example.com/a?b=1'), 'https://example.com/a?b=1');
  assert.equal(browserUrlFor(link('https://www.facebook.com/', { openExternal: false }), 'https://example.com/'), null);
});

test('links wrapped by the site are unwrapped', () => {
  const wrapped = `https://l.facebook.com/l.php?u=${encodeURIComponent('https://pureinfotech.com/x/?fbclid=1')}&h=abc`;
  assert.equal(browserUrlFor(fb, wrapped), 'https://pureinfotech.com/x/?fbclid=1');
  assert.equal(browserUrlFor(link('https://mail.google.com/'), 'https://www.google.com/url?q=https://example.com/&sa=D'), 'https://example.com/');
  assert.equal(browserUrlFor(fb, `https://l.facebook.com/l.php?u=${encodeURIComponent('https://m.facebook.com/p')}`), null);
  assert.equal(browserUrlFor(fb, 'https://l.facebook.com/l.php?u=javascript:alert(1)'), null);
});

test('same site, sign-in pages, allowed hosts and non-web addresses stay in the app', () => {
  assert.equal(browserUrlFor(fb, 'https://business.facebook.com/x'), null);
  assert.equal(browserUrlFor(fb, 'https://accounts.google.com/o/oauth2/auth'), null);
  assert.equal(browserUrlFor(link('https://a.com/', { allowedPopupHosts: ['b.com'] }), 'https://www.b.com/'), null);
  assert.equal(browserUrlFor(fb, 'about:blank'), null);
  assert.equal(browserUrlFor(fb, 'file:///C:/x.exe'), null);
  assert.equal(browserUrlFor(link('http://localhost:3000/'), 'http://localhost:4000/'), null);
});

test('siteOf', () => {
  assert.equal(siteOf('www.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(siteOf('m.facebook.com'), 'facebook.com');
  assert.equal(siteOf('127.0.0.1'), '127.0.0.1');
  assert.equal(siteOf('x.com'), 'x.com');
});
