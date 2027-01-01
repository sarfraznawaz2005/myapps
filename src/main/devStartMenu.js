'use strict';

const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { app, Notification, shell } = require('electron');

const WAIT_MS = 10000;
const POLL_MS = 100;

// Dev runs only. Windows shows toasts only for an app it knows, so Electron adds a
// Start menu shortcut for electron.exe the first time notifications are used: an
// "Electron" entry. Give Windows the name and icon through the registry instead (per
// user), then remove that shortcut. Electron does not add it again in the same run.
function keepStartMenuClean(appId) {
  if (app.isPackaged || process.platform !== 'win32') return;
  const key = `HKCU\\Software\\Classes\\AppUserModelId\\${appId}`;
  const icon = path.join(__dirname, '..', '..', 'assets', 'icon.png');
  const set = (name, value, done) => execFile('reg', ['add', key, '/v', name, '/d', value, '/f'], { windowsHide: true }, done);
  set('DisplayName', 'My Apps (dev)', (err) => {
    if (err) return; // without it toasts need the shortcut: leave it alone
    set('IconUri', icon, () => {});
    Notification.isSupported(); // makes Electron add the shortcut now, not at the first toast
    const file = path.join(app.getPath('appData'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Electron.lnk');
    const until = Date.now() + WAIT_MS;
    const timer = setInterval(() => {
      if (Date.now() > until) clearInterval(timer);
      try {
        if (!fs.existsSync(file)) return;
        // Another project's Electron shortcut is not ours to remove.
        if (shell.readShortcutLink(file).target.toLowerCase() === process.execPath.toLowerCase()) fs.unlinkSync(file);
      } catch (_e) { /* still being written: next round */ }
    }, POLL_MS);
  });
}

module.exports = { keepStartMenuClean };
