'use strict';

const { app } = require('electron');

// DNS-over-HTTPS templates for the built-in provider choices. See
// https://github.com/curl/curl/wiki/DNS-over-HTTPS#publicly-available-servers
const PROVIDER_SERVERS = {
  google: ['https://dns.google/dns-query'],
  cloudflare: ['https://cloudflare-dns.com/dns-query'],
};

// A DNS-over-HTTPS server is not used at once: Chromium checks it first (about 8
// seconds, measured on Electron 44) and asks the normal DNS until then. When the
// normal DNS blocks a site, a page opened in that time fails with "name not resolved".
const SETTLE_MS = 20000;
let settlingUntil = 0;

function isDnsSettling(now = Date.now()) {
  return now < settlingUntil;
}

function configure(servers) {
  settlingUntil = Date.now() + SETTLE_MS;
  // 'automatic' (not 'secure') — falls back to normal DNS if this server is
  // ever unreachable, instead of breaking every site's name resolution.
  app.configureHostResolver({ secureDnsMode: 'automatic', secureDnsServers: servers });
}

// Applied at startup and again whenever the user changes the setting —
// Electron allows calling this any time after 'ready', not just once.
function applyDnsSettings(settings) {
  const provider = settings.dnsProvider || 'system';
  settlingUntil = 0;
  if (provider === 'system') {
    app.configureHostResolver({ secureDnsMode: 'automatic' });
    return;
  }
  if (provider === 'custom') {
    const url = (settings.dnsCustomServer || '').trim();
    if (!url) {
      app.configureHostResolver({ secureDnsMode: 'automatic' });
      return;
    }
    configure([url]);
    return;
  }
  const servers = PROVIDER_SERVERS[provider];
  if (!servers) return;
  configure(servers);
}

module.exports = { applyDnsSettings, isDnsSettling, SETTLE_MS };
