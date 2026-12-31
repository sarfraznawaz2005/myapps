'use strict';

// Decides which new-window links leave the app for the default browser
// (Edit dialog > "Open unrelated links in the default browser"). Pure.

// Sites wrap outside links in an address of their own, so by host alone they
// look like a page of the site itself. Param names that hold the real address.
const REDIRECTORS = [
  { host: /^(l|lm)\.(facebook|messenger|instagram|threads)\.(com|net)$/, path: /^\/(l\.php)?$/, params: ['u'] },
  { host: /^(www\.)?google\.[a-z.]+$/, path: /^\/url$/, params: ['q', 'url'] },
  { host: /^(www\.)?youtube\.com$/, path: /^\/redirect$/, params: ['q'] },
];

// Sign-in pages must stay in the app: the login belongs to the link's session.
const LOGIN_HOSTS = [
  'accounts.google.com', 'login.microsoftonline.com', 'login.microsoft.com', 'login.live.com',
  'appleid.apple.com', 'auth.openai.com',
];

// Other addresses of a site: they redirect to it.
const ALIASES = {
  'youtu.be': 'youtube.com', 'fb.watch': 'facebook.com', 'fb.com': 'facebook.com', 'fb.me': 'facebook.com',
  'twitter.com': 'x.com', 'instagr.am': 'instagram.com',
};

function parseWeb(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u : null;
  } catch (_e) { return null; }
}

// The address inside a redirector link, or null if `url` is not one.
function unwrap(url) {
  const u = parseWeb(url);
  const r = u && REDIRECTORS.find((x) => x.host.test(u.hostname) && x.path.test(u.pathname));
  if (!r) return null;
  const inner = r.params.map((p) => u.searchParams.get(p)).find((v) => parseWeb(v));
  return inner || null;
}

// "facebook.com" for m.facebook.com, "bbc.co.uk" for www.bbc.co.uk. IP
// addresses and single names (localhost) stay whole.
function siteOf(hostname) {
  const host = hostname.toLowerCase();
  const parts = host.split('.');
  if (parts.length < 3 || /^[\d.]+$/.test(host) || host.startsWith('[')) return host;
  const secondLevel = parts[parts.length - 1].length === 2 && /^(com?|net|org|gov|edu|ac)$/.test(parts[parts.length - 2]);
  return parts.slice(secondLevel ? -3 : -2).join('.');
}

const hostIn = (host, list) => list.some((h) => host === h || host.endsWith(`.${h}`));

// True when `target` (a URL object) is on the site of a link the user added: the
// same host or one below it. google.com is not part of a saved mail.google.com.
// The port counts too, as localhost:3000 and localhost:4173 are different apps.
function isAddedSite(target, links) {
  const bare = target.hostname.replace(/^www\./, '');
  const host = ALIASES[bare] || bare;
  return links.some((l) => {
    const u = parseWeb(l.url);
    return !!u && u.port === target.port && hostIn(host, [u.hostname.replace(/^www\./, '')]);
  });
}

// The address to open in the default browser, or null when it stays in the app.
// `links`: every saved link. Their sites stay in the app, whatever the setting.
function browserUrlFor(link, url, links = []) {
  const nav = (link && link.navigation) || {};
  if (!nav.openExternal) return null;
  const target = parseWeb(unwrap(url) || url);
  const home = parseWeb(link.url);
  if (!target || !home) return null;
  if (siteOf(target.hostname) === siteOf(home.hostname)) return null;
  if (isAddedSite(target, links)) return null;
  if (hostIn(target.hostname, LOGIN_HOSTS) || hostIn(target.hostname, nav.allowedPopupHosts || [])) return null;
  return target.href;
}

module.exports = { browserUrlFor, unwrap, siteOf };
