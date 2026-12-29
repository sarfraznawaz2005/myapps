'use strict';

const { session, app } = require('electron');
const permissionPrompt = require('./permissionPrompt');
const adblock = require('./adblock');
const proxy = require('./proxy');
const downloads = require('./downloads');
const { matchChromeVersion } = require('./userAgent');

const preparedPartitions = new Set();
const defaultUserAgents = new Map(); // partition -> its normal (cleaned) user-agent

// Google (and others) block user agents containing "Electron/". Strip that
// token (and our own app token) from the UA Chromium would otherwise send,
// per session, before the first navigation.
function cleanedUserAgent(ses) {
  const raw = ses.getUserAgent();
  return raw
    .split(' ')
    .filter((tok) => !tok.startsWith('Electron/') && !tok.startsWith('MyApps/'))
    .join(' ')
    .trim();
}

// The link's custom user-agent, with the real engine's Chrome version, or null.
function customUserAgent(link) {
  return (link.userAgent && matchChromeVersion(link.userAgent, process.versions.chrome)) || null;
}

function getLinkSession(link, store) {
  const ses = session.fromPartition(link.partition);
  // The handlers below run for as long as the app is open, across many
  // reloads/hibernate cycles — closing over the `link` argument from this
  // one call would freeze whatever allowMedia/allowLocation were at
  // registration time. Look the link up fresh on every permission check
  // instead, so edits made later (in the Edit dialog, or via the live
  // Allow/Block prompt below) actually take effect without a restart.
  const liveLink = () => store.getState().links.find((l) => l.id === link.id) || link;

  if (!preparedPartitions.has(link.partition)) {
    preparedPartitions.add(link.partition);
    try {
      defaultUserAgents.set(link.partition, cleanedUserAgent(ses));
      ses.setUserAgent(customUserAgent(link) || defaultUserAgents.get(link.partition));
    } catch (_e) { /* ignore */ }
    downloads.attach(ses, link.id);

    ses.setPermissionRequestHandler((_webContents, permission, callback, details) => {
      if (permission === 'notifications') return callback(true);
      if (permission === 'media') {
        const l = liveLink();
        if (l.navigation.mediaDecided) {
          const allow = !!l.navigation.allowMedia;
          // Already decided (either via the prompt below, or preset by hand
          // in the Edit dialog) — still toast every time a site actually
          // uses it, not just the one-time decision, so it's never silent.
          permissionPrompt.toast(allow ? 'success' : 'warning', `Camera & mic ${allow ? 'allowed' : 'blocked'} for ${l.name}.`);
          return callback(allow);
        }
        // First time this link has asked — show a real Allow/Block prompt
        // (like Chrome does) instead of silently denying, and remember the
        // answer so we never ask again for this link.
        permissionPrompt.ask(l, 'media').then(({ allow, decided }) => {
          if (decided) {
            store.updateLink(l.id, { navigation: { allowMedia: allow, mediaDecided: true } });
            permissionPrompt.toast(
              allow ? 'success' : 'warning',
              `Camera & mic ${allow ? 'allowed' : 'blocked'} for ${l.name}.`
            );
          }
          callback(allow);
        });
        return;
      }
      if (permission === 'geolocation') {
        const l = liveLink();
        const allow = !!l.navigation.allowLocation;
        // Chromium's own geolocation path (e.g. a frame our JS-level shim
        // doesn't reach) never touches ipc.js/geolocation.js, so it needs
        // its own toast — otherwise a grant here is completely silent.
        permissionPrompt.toast(allow ? 'success' : 'warning', `Location ${allow ? 'allowed' : 'blocked'} for ${l.name}.`);
        return callback(allow);
      }
      if (permission === 'midi' || permission === 'midiSysex') return callback(false);
      if (permission === 'pointerLock' || permission === 'fullscreen') return callback(true);
      // File System Access API (showDirectoryPicker/showOpenFilePicker read-write).
      // The user already chose the file/folder via a native OS dialog before this
      // fires, so it's the same informed consent Chrome grants automatically.
      if (permission === 'fileSystem') return callback(true);
      // Write-only clipboard access (a site's own "Copy link" button). Chrome
      // allows it without a prompt. Reading the clipboard stays blocked.
      if (permission === 'clipboard-sanitized-write') return callback(true);
      return callback(false);
    });

    ses.setPermissionCheckHandler((_webContents, permission) => {
      if (permission === 'notifications') return true;
      if (permission === 'clipboard-sanitized-write') return true;
      if (permission === 'media') return !!liveLink().navigation.allowMedia;
      if (permission === 'geolocation') return !!liveLink().navigation.allowLocation;
      // Must match the request handler above: Electron consults this check for a
      // picked file/folder, and answering false makes the picker fail silently.
      if (permission === 'fileSystem') return true;
      return false;
    });
  } else {
    // A cleared custom user-agent goes back to the normal one, without an app restart.
    const ua = customUserAgent(link) || defaultUserAgents.get(link.partition) || app.userAgentFallback;
    try { if (ses.getUserAgent() !== ua) ses.setUserAgent(ua); } catch (_e) { /* ignore */ }
  }
  // Re-applied on every call so toggling "Block ads" in the Edit dialog takes
  // effect the next time the link loads, without a restart.
  adblock.setEnabled(ses, link.navigation.blockAds !== false);
  proxy.applyToSession(ses, link.partition, proxy.resolveProxyConfig(link, store.getState().settings));
  return ses;
}

module.exports = { getLinkSession, cleanedUserAgent };
