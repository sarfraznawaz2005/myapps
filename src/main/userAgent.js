'use strict';

// Google (and others) block sign-in when a user-agent claims a Chrome version
// the engine is not: e.g. "Chrome/154" on a Chromium 152 engine shows
// "Couldn't sign you in - this browser or app may not be secure".
// Pure: rewrites the Chrome/ and Edg/ versions to the real engine's major,
// in Chrome's reduced form (152.0.0.0). Other user-agents are left as they are.
function matchChromeVersion(ua, chromeVersion) {
  if (typeof ua !== 'string') return ua;
  const trimmed = ua.trim();
  if (!trimmed) return null;
  const major = String(chromeVersion || '').split('.')[0];
  if (!/^\d+$/.test(major)) return trimmed;
  return trimmed.replace(/\b(Chrome|Edg)\/\d+(?:\.\d+)*/g, `$1/${major}.0.0.0`);
}

module.exports = { matchChromeVersion };
