'use strict';

const { app, BrowserWindow, Menu, clipboard, nativeImage, dialog, shell } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CH } = require('./constants');
const { unwrap } = require('./externalLinks');

// Popup windows get the password-manager part of the link preload, so
// "Save password?" and autofill work there too.
const POPUP_PRELOAD = path.join(__dirname, '..', '..', 'preload', 'link-preload.js');
function popupWebPreferences(session) {
  return {
    session,
    preload: POPUP_PRELOAD,
    additionalArguments: ['--myapps-popup'],
    contextIsolation: true,
    nodeIntegration: false,
  };
}

function toastToShell(mainWindow, type, message) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send(CH.SHELL_TOAST, { type, message });
}

// Downloads a picture through Electron's own network layer (not a page-JS
// fetch(), so a site's CORS rules never enter into it) and puts the result
// on the clipboard. Used as a fallback for sites (Instagram) that hide the
// real <img> behind an invisible layer, so Chromium's own "right-clicked an
// image" detection misses it.
function copyImageFromUrl(webContents, url) {
  const tmpPath = path.join(os.tmpdir(), `myapps-copyimg-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const ses = webContents.session;
  return new Promise((resolve, reject) => {
    const onWillDownload = (_e, item) => {
      ses.removeListener('will-download', onWillDownload);
      item.setSavePath(tmpPath);
      item.once('done', (_e2, state) => {
        state === 'completed' ? resolve() : reject(new Error('download ' + state));
      });
    };
    ses.on('will-download', onWillDownload);
    // Some image CDNs (Instagram's included) refuse the request without a
    // Referer matching the page it's normally loaded from.
    webContents.downloadURL(url, { headers: { Referer: webContents.getURL() } });
  }).then(async () => {
    const bytes = await fs.promises.readFile(tmpPath);
    fs.unlink(tmpPath, () => {});

    let img = nativeImage.createFromBuffer(bytes);
    if (img.isEmpty()) {
      // nativeImage can't decode some formats directly (WebP is common on
      // Instagram) — have the page's own browser engine decode it via a
      // canvas instead, then hand nativeImage a PNG, which it always reads.
      // A data: URL source never taints the canvas, so this works
      // regardless of the original image's cross-origin CORS rules.
      const mime = bytes[0] === 0x89 ? 'image/png' : (bytes[8] === 0x57 ? 'image/webp' : 'image/jpeg');
      const b64 = bytes.toString('base64');
      const pngDataUrl = await webContents.executeJavaScript(`(function () {
        return new Promise((resolve, reject) => {
          const img = new Image();
          img.onload = () => {
            const canvas = document.createElement('canvas');
            canvas.width = img.naturalWidth;
            canvas.height = img.naturalHeight;
            canvas.getContext('2d').drawImage(img, 0, 0);
            resolve(canvas.toDataURL('image/png'));
          };
          img.onerror = () => reject(new Error('renderer could not decode image'));
          img.src = "data:${mime};base64,${b64}";
        });
      })()`);
      const pngBytes = Buffer.from(pngDataUrl.split(',')[1], 'base64');
      img = nativeImage.createFromBuffer(pngBytes);
    }
    if (img.isEmpty()) throw new Error('could not decode downloaded image');
    clipboard.writeImage(img);
  });
}

// Picks a filename in the Downloads folder that doesn't already exist,
// so a repeat download doesn't silently overwrite an earlier one.
function uniqueDownloadPath(filename) {
  const dir = app.getPath('downloads');
  let candidate = path.join(dir, filename);
  if (!fs.existsSync(candidate)) return candidate;
  const { name, ext } = path.parse(filename);
  let i = 2;
  do {
    candidate = path.join(dir, `${name} (${i})${ext}`);
    i++;
  } while (fs.existsSync(candidate));
  return candidate;
}

// Saves a picture straight to the Downloads folder via Electron's own
// network layer, same as copyImageFromUrl above (so it works on sites that
// hide the real <img>, and isn't subject to page-level CORS rules).
function downloadImageToDisk(webContents, url) {
  const ses = webContents.session;
  return new Promise((resolve, reject) => {
    const onWillDownload = (_e, item) => {
      ses.removeListener('will-download', onWillDownload);
      item.setSavePath(uniqueDownloadPath(item.getFilename() || 'image'));
      item.once('done', (_e2, state) => {
        state === 'completed' ? resolve() : reject(new Error('download ' + state));
      });
    };
    ses.on('will-download', onWillDownload);
    webContents.downloadURL(url, { headers: { Referer: webContents.getURL() } });
  });
}

// "ymark" for ymark://add?..., null for a normal web address. Such a link
// belongs to another installed app (mailto:, tg:, zoommtg:...), not a window.
const WEB_SCHEMES = new Set(['http', 'https', 'about', 'blob', 'data', 'javascript', 'file', 'chrome', 'devtools', 'view-source']);
function externalAppScheme(url) {
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(typeof url === 'string' ? url.trim() : '');
  if (!m) return null;
  const scheme = m[1].toLowerCase();
  return WEB_SCHEMES.has(scheme) ? null : scheme;
}

// A page can ask for any app link, so the user confirms first, like a browser.
// "Do not ask again" is saved in settings.trustedAppSchemes (set by main.js).
let appStore = null;
function initExternalApps(store) { appStore = store; }
function trustedAppSchemes() {
  const list = appStore && appStore.getState().settings.trustedAppSchemes;
  return Array.isArray(list) ? list : [];
}
async function openInExternalApp(url, scheme, parent) {
  if (!trustedAppSchemes().includes(scheme)) {
    const opts = {
      type: 'question',
      buttons: ['Open', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      message: `Open this "${scheme}:" link in its app?`,
      detail: url.length > 300 ? `${url.slice(0, 300)}...` : url,
      checkboxLabel: `Do not ask again for "${scheme}:" links`,
    };
    const res = await (parent && !parent.isDestroyed() ? dialog.showMessageBox(parent, opts) : dialog.showMessageBox(opts));
    if (res.response !== 0) return;
    if (res.checkboxChecked && appStore) appStore.updateSettings({ trustedAppSchemes: [...new Set([...trustedAppSchemes(), scheme])] });
  }
  shell.openExternal(url).catch(() => {});
}

// Wires window.open()/target=_blank handling on a webContents so every
// window it spawns — and every window THAT spawns, and so on — inherits
// `ses` and gets the same right-click menu. Recursing on 'did-create-window'
// matters: without it, only the FIRST popup gets the shared session: a
// popup opened from *within* a popup (e.g. a story viewer opening the next
// story in its own window) falls back to Electron's default handler, which
// creates a brand-new window with a fresh, empty session — so a logged-in
// site suddenly shows logged out two windows deep.
// `shouldAllow(url)` can veto a popup (return false to deny it); omitted,
// every popup is allowed.
// `resolveSession(url)` may return a different session (the one of a saved
// link that owns that site) or null to keep `ses`.
// `toBrowser(url)` returns the address to open in the default browser instead
// of a window here, or null (see externalLinks.js).
function wirePopupSessions(webContents, ses, mainWindow, shouldAllow = () => true, resolveSession = () => null, toBrowser = () => null) {
  let scripted = false; // the window being opened is a sized popup, e.g. a login
  webContents.setWindowOpenHandler((details) => {
    const { url } = details;
    // Without this the app link opens an empty window and its app never starts.
    const scheme = externalAppScheme(url);
    if (scheme) {
      openInExternalApp(url, scheme, BrowserWindow.fromWebContents(webContents) || mainWindow);
      return { action: 'deny' };
    }
    // A page waits for a sized popup (login, share) or a form result to report
    // back, so those stay here.
    scripted = !!details.postBody || (details.disposition === 'new-window' && !!details.features);
    const outside = scripted ? null : toBrowser(url);
    if (outside) {
      shell.openExternal(outside).catch(() => {});
      return { action: 'deny' };
    }
    if (!shouldAllow(url, details)) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        autoHideMenuBar: true,
        backgroundColor: '#ffffff',
        webPreferences: popupWebPreferences(resolveSession(url) || ses),
      },
    };
  });
  webContents.on('did-create-window', (childWindow) => {
    const mayLeave = !scripted;
    matchSessionUserAgent(childWindow.webContents);
    attachEditContextMenu(childWindow.webContents, { withPageControls: true, mainWindow });
    // Use the session the window really got, so deeper popups keep it.
    wirePopupSessions(childWindow.webContents, childWindow.webContents.session, mainWindow, shouldAllow, resolveSession, toBrowser);

    // A popup often starts on a redirector (about:blank, tiktok.com/link/...)
    // and only then lands on the real site. A window's session cannot change
    // after it exists, so when it heads to a site owned by another saved
    // link, reopen that URL in a fresh window on that link's session.
    const wc = childWindow.webContents;
    // The same start can lead to an unrelated site: until a real page has shown,
    // send that to the default browser too.
    let landed = false;
    wc.on('did-navigate', (_e, pageUrl) => { if (/^https?:/i.test(pageUrl) && !unwrap(pageUrl)) landed = true; });
    const reroute = (event, navUrl) => {
      const outside = mayLeave && !landed && event.isMainFrame !== false ? toBrowser(navUrl) : null;
      if (outside) {
        event.preventDefault();
        shell.openExternal(outside).catch(() => {});
        if (!childWindow.isDestroyed()) childWindow.close();
        return;
      }
      const target = resolveSession(navUrl);
      if (!target || target === wc.session) return;
      event.preventDefault();
      openWindowOnSession(target, navUrl, wc.getURL(), mainWindow, shouldAllow, resolveSession, toBrowser);
      if (!childWindow.isDestroyed()) childWindow.close();
    };
    wc.on('will-redirect', (event, navUrl) => reroute(event, navUrl || event.url));
    wc.on('will-navigate', (event, navUrl) => reroute(event, navUrl || event.url));
  });
}

// A window.open() popup ignores its session's user-agent: its page reports
// app.userAgentFallback instead (tested on Electron 44; setUserAgent and a
// reload do not help). So a link with a custom user-agent (Edit dialog)
// would lose it in every popup. Chrome's DevTools protocol override does
// reach the popup's first load. Client hints go with it, else
// navigator.userAgentData would report no brands at all.
function matchSessionUserAgent(wc) {
  const ua = wc.session.getUserAgent();
  if (!ua || ua === app.userAgentFallback) return;
  const { clientHintsFor } = require('./viewManager'); // lazy: viewManager requires this file
  const m = ua.match(/Chrome\/([\d.]+)/);
  try {
    if (!wc.debugger.isAttached()) wc.debugger.attach('1.3');
    wc.debugger.sendCommand('Emulation.setUserAgentOverride', {
      userAgent: ua,
      userAgentMetadata: clientHintsFor(m ? m[1] : process.versions.chrome, false),
    }).catch(() => {});
  } catch (_e) { /* protocol busy: the page keeps the fallback user-agent */ }
}

function openWindowOnSession(ses, url, referrer, mainWindow, shouldAllow, resolveSession, toBrowser) {
  const child = new BrowserWindow({
    width: 1100,
    height: 800,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: popupWebPreferences(ses),
  });
  attachEditContextMenu(child.webContents, { withPageControls: true, mainWindow });
  wirePopupSessions(child.webContents, ses, mainWindow, shouldAllow, resolveSession, toBrowser);
  child.loadURL(url, referrer && referrer !== 'about:blank' ? { httpReferrer: referrer } : undefined);
}

// Opens a link in a brand-new window on the same session (cookies/login)
// as the page the link was right-clicked on — so a logged-in site stays
// logged in in the new window, same as a real browser's "Open in new
// window". httpReferrer mirrors what a real click would send.
function openLinkInNewWindow(webContents, url, mainWindow) {
  const ses = webContents.session;
  const child = new BrowserWindow({
    width: 1100,
    height: 800,
    autoHideMenuBar: true,
    backgroundColor: '#ffffff',
    icon: path.join(__dirname, '..', '..', 'assets', 'icon.png'),
    webPreferences: popupWebPreferences(ses),
  });
  attachEditContextMenu(child.webContents, { withPageControls: true, mainWindow });
  wirePopupSessions(child.webContents, ses, mainWindow);
  child.loadURL(url, { httpReferrer: webContents.getURL() });
}

// Electron ships no default right-click menu (Copy/Paste/Select All) —
// unlike a real browser, that only exists if the app builds one itself via
// the 'context-menu' event. Attach this to every webContents that should
// behave like a normal text field/page: the shell's own inputs, and every
// loaded link.
//
// withPageControls adds Back/Forward/Reload/Copy page URL as a fallback so
// right-clicking blank space on a loaded link's page (no text field, no
// selection, no link under the cursor) still shows a menu, like a real
// browser — instead of showing nothing at all.
//
// withUrlBarPasteAndGo adds "Paste and Go" when the right-click lands on the
// shell toolbar's URL input (#tb-url). Only the shell sets it, so a site's
// own element with that id never gets the item.
function attachEditContextMenu(webContents, { withPageControls = false, withUrlBarPasteAndGo = false, mainWindow = null } = {}) {
  webContents.on('context-menu', async (_event, params) => {
    const template = [];

    let onUrlBar = false;
    if (withUrlBarPasteAndGo && params.isEditable) {
      try {
        onUrlBar = await webContents.executeJavaScript(`(function () {
          const el = document.elementFromPoint(${params.x}, ${params.y});
          return !!el && el.id === 'tb-url';
        })()`);
      } catch (_e) { /* ignore */ }
    }

    // If Chromium didn't recognize an image directly under the cursor,
    // check every layer actually stacked at that point — some sites put an
    // invisible click-catcher on top of the real picture.
    let fallbackImageUrl = null;
    if (params.mediaType !== 'image') {
      try {
        fallbackImageUrl = await webContents.executeJavaScript(`(function () {
          const stack = document.elementsFromPoint(${params.x}, ${params.y});
          for (const el of stack) {
            if (el.tagName === 'IMG' && (el.currentSrc || el.src)) return el.currentSrc || el.src;
          }
          return null;
        })()`);
      } catch (_e) { /* ignore */ }
    }

    if (params.misspelledWord) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
        template.push({ label: suggestion, click: () => webContents.replaceMisspelling(suggestion) });
      }
      if (params.dictionarySuggestions.length) template.push({ type: 'separator' });
      template.push({
        label: 'Add to dictionary',
        click: () => webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      });
      template.push({ type: 'separator' });
    }

    if (params.isEditable) {
      template.push(
        { label: 'Cut', role: 'cut', enabled: params.editFlags.canCut },
        { label: 'Copy', role: 'copy', enabled: params.editFlags.canCopy },
        { label: 'Paste', role: 'paste', enabled: params.editFlags.canPaste }
      );
      if (onUrlBar) {
        // await: newer Electron may hand back a Promise instead of a string.
        let pasted = '';
        try { pasted = String((await clipboard.readText()) || '').trim(); } catch (_e) { /* empty clipboard */ }
        template.push({
          label: 'Paste and Go',
          enabled: !!pasted,
          // The toolbar handles the event, so it navigates the same way as
          // typing in the URL bar and pressing Enter.
          click: () => webContents.executeJavaScript(
            `window.dispatchEvent(new CustomEvent('__myapps-paste-and-go', { detail: ${JSON.stringify(pasted)} }))`
          ).catch(() => {}),
        });
      }
      template.push(
        { type: 'separator' },
        { label: 'Select All', role: 'selectAll', enabled: params.editFlags.canSelectAll }
      );
    } else if (params.selectionText) {
      template.push({ label: 'Copy', role: 'copy' });
    }

    const imageUrl = params.mediaType === 'image' ? params.srcURL : fallbackImageUrl;
    if (params.mediaType === 'image' || fallbackImageUrl) {
      if (template.length) template.push({ type: 'separator' });
      template.push({
        label: 'Copy Image',
        click: () => (params.mediaType === 'image'
          ? Promise.resolve(webContents.copyImageAt(params.x, params.y))
          : copyImageFromUrl(webContents, imageUrl)
        ).then(
          () => toastToShell(mainWindow, 'success', 'Image copied to clipboard'),
          (err) => toastToShell(mainWindow, 'error', 'Copy Image failed: ' + String((err && err.message) || err))
        ),
      });
      template.push({
        label: 'Download Image',
        click: () => downloadImageToDisk(webContents, imageUrl).then(
          () => toastToShell(mainWindow, 'success', 'Image downloaded'),
          (err) => toastToShell(mainWindow, 'error', 'Download Image failed: ' + String((err && err.message) || err))
        ),
      });
    }

    if (params.linkURL) {
      if (template.length) template.push({ type: 'separator' });
      template.push({ label: 'Copy link address', click: () => clipboard.writeText(params.linkURL) });
      template.push({
        label: 'Open in new window',
        click: () => openLinkInNewWindow(webContents, params.linkURL, mainWindow),
      });
    }

    if (!template.length && withPageControls) {
      const history = webContents.navigationHistory;
      template.push(
        { label: 'Back', enabled: history.canGoBack(), click: () => history.goBack() },
        { label: 'Forward', enabled: history.canGoForward(), click: () => history.goForward() },
        { label: 'Reload', click: () => webContents.reload() },
        { type: 'separator' },
        { label: 'Copy page URL', click: () => clipboard.writeText(webContents.getURL()) }
      );
    }

    if (!template.length) return;
    Menu.buildFromTemplate(template).popup();
  });
}

module.exports = { attachEditContextMenu, wirePopupSessions, externalAppScheme, initExternalApps };
