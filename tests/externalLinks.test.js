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

test('sites of links the user added stay in the app', () => {
  const wa = link('https://web.whatsapp.com/');
  const links = [wa, fb, link('https://mail.google.com/'), link('https://www.youtube.com/'), link('https://x.com/'), link('http://localhost:4173/')];
  const go = (url) => browserUrlFor(wa, url, links);
  assert.equal(go('https://www.facebook.com/share/v/1cJGypo69y/'), null);
  assert.equal(go('https://m.facebook.com/x'), null);
  assert.equal(go('https://youtu.be/abc'), null);
  assert.equal(go('https://twitter.com/a/status/1'), null);
  assert.equal(go('http://localhost:4173/a'), null);
  assert.equal(go('http://localhost:3000/'), 'http://localhost:3000/');
  assert.equal(go('https://www.google.com/search?q=a'), 'https://www.google.com/search?q=a');
  assert.equal(go('https://notfacebook.com/'), 'https://notfacebook.com/');
  assert.equal(go('https://facebook.com.example.com/'), 'https://facebook.com.example.com/');
});

test('siteOf', () => {
  assert.equal(siteOf('www.bbc.co.uk'), 'bbc.co.uk');
  assert.equal(siteOf('m.facebook.com'), 'facebook.com');
  assert.equal(siteOf('127.0.0.1'), '127.0.0.1');
  assert.equal(siteOf('x.com'), 'x.com');
});
