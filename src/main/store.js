'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');
const { STORE_VERSION } = require('./constants');
const { matchChromeVersion } = require('./userAgent');

function genId() {
  return crypto.randomUUID();
}

function defaultSettings() {
  return {
    closeToTray: true,
    startWithOS: false,
    startMinimized: false,
    showTrayIcon: true,
    flashTaskbar: true,
    showOverlayIcon: true,
    overlayStyle: 'digit', // digit | dot
    notifyOnlyWhenUnfocused: true,
    showNotificationContents: true, // false: toasts hide the sender and message text
    dnd: { enabled: false, until: null },
    theme: 'dark', // dark | light
    accent: '#3b82f6',
    scrollArrows: false,
    highlightKeywords: [], // global: words highlighted on every page (toolbar highlighter)
    defaultHibernate: 'idle', // never | idle | manual (new links only)
    hibernateOnTrayMinutes: 0, // 0 = disabled
    openExternalLinksInBrowser: true,
    spellcheck: false, // opt-in: loads a dictionary + spell-check thread per link
    passwordManager: false, // opt-in: save + autofill logins (see passwords.js)
    lockIdleMinutes: 0, // 0 = never auto-lock; only used when a lock password is set
    revealPassword: true, // eye button on password fields to show what was typed
    linkSwitcher: true, // Ctrl+Tab: pick a link from cards, let go of Ctrl to switch (while My Apps has focus)
    imageZoom: true, // hover a picture on any site to see it enlarged
    blurSidebar: false, // blur link names and icons in the sidebar until the mouse is over it
    autoHideSidebar: false, // hide the whole sidebar until the mouse goes to the far left edge
    autoHideToolbar: false, // hide the toolbar until the mouse goes to the top edge (pages move down while it shows)
    confirmDelete: true,
    trustedAppSchemes: [], // app links (ymark:, mailto:...) that open without asking ("Do not ask again")
    dnsProvider: 'system', // system | google | cloudflare | custom
    dnsCustomServer: '', // DNS-over-HTTPS URL, used when dnsProvider is 'custom'
    proxyServer: '', // global proxy for every link, e.g. http://host:8080 or socks5://host:1080; empty = Windows proxy
    globalHotkey: 'Super+Ctrl+Up', // system-wide key that shows/hides the app (Win+Ctrl+Up); empty = off. Win+Shift+Up is taken by Windows
    manualLocation: '', // 'lat,lon' — when set, sent to links instead of asking Windows
    trayHintShown: false,
    autoLaunchInitialized: false,
    autoUpdateCheck: true, // look for a new version at start and every 6 hours
  };
}

function defaultUi() {
  return {
    window: { x: null, y: null, width: 1280, height: 860, maximized: false },
    sidebarWidth: 240,
    sidebarCollapsed: false,
    sidebarFooterOpen: false,
    ungroupedCollapsed: false,
    lastActiveLinkId: null,
    showToolbar: true,
  };
}

function defaultState() {
  return {
    version: STORE_VERSION,
    settings: defaultSettings(),
    ui: defaultUi(),
    groups: [],
    links: [],
    userscripts: [],
    commands: [],
    notes: {}, // exact page URL -> { text, updatedAt }
    customCss: {}, // domain (no "www.") -> { css, updatedAt }, applied to every page on that domain
    // Partitions of deleted links. Their folders are removed on the next
    // start, before any session exists (see storageCleanup.removePending).
    pendingPartitionCleanup: [],
  };
}

function cleanPending(value) {
  return Array.isArray(value) ? value.filter((p) => typeof p === 'string') : [];
}

function cleanCustomCss(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

// A custom user-agent is saved with the real engine's Chrome version (see
// userAgent.js). Outside Electron (tests) there is no Chrome version: kept as is.
function fixLinkUserAgent(link) {
  if (link && typeof link.userAgent === 'string') {
    link.userAgent = matchChromeVersion(link.userAgent, process.versions.chrome);
  }
  return link;
}

function defaultLinkFields() {
  return {
    icon: { mode: 'auto', path: null, url: null, fallbackLetter: null, fallbackColor: '#3b82f6' },
    userAgent: null,
    proxy: { mode: 'global', server: '' }, // global = use Settings proxy | none = direct | custom = server below
    reloadMinutes: 0, // periodic reload every N minutes; 0 = off
    viewMode: 'desktop', // desktop | mobile (mobile = phone user-agent + narrow touch screen)
    zoom: 1,
    darkMode: false, // toolbar toggle: force a dark look on this link's pages
    // WhatsApp Web extras (only used when the link is web.whatsapp.com). Per link,
    // so a standard and a business WhatsApp keep separate choices.
    whatsapp: {
      blurNames: false,
      blurPhotos: false,
      blurMessages: false,
      blurRecent: false,
      hideOnline: false,
      viewStatusPrivately: false,
      restoreDeleted: false,
      notifyOnline: false,
      resizableSidebar: false,
      sidebarWidth: 0, // pixels the user dragged the chat list to; 0 = WhatsApp's own width
      notifyContacts: [], // names or phone numbers to notify about
    },
    muted: false,
    keepPlaying: false,
    enabled: true,
    openOnStartup: false,
    notifications: { enabled: true, synthesize: 'auto', sound: true },
    unread: {
      enabled: true,
      title: { mode: 'auto', regex: null },
      badge: { enabled: true },
      favicon: { mode: 'auto', baselineHash: null },
      expert: {
        enabled: false,
        selector: '',
        source: 'text', // text | attr | count | value
        attr: '',
        regex: '',
        mode: 'number', // number | presence
        aggregate: 'first', // first | sum | max
        intervalMs: 15000,
      },
    },
    // Also fills gaps in saved links on load, so it must stay "never sleeps by
    // itself". New links get their real default in createLink().
    hibernate: { policy: 'manual', minutes: 30, keepAwake: true },
    // mediaDecided/locationDecided: false means "never asked yet" — the live
    // Allow/Block prompt shows the first time this link requests that
    // permission, then flips the flag true so it never asks again (same as
    // the Edit dialog's checkboxes, which also set it true when flipped by hand).
    navigation: {
      openExternal: false,
      // Links that would open a new window load in the link's own tab instead.
      openInline: false,
      allowedPopupHosts: [],
      allowMedia: false,
      mediaDecided: false,
      allowLocation: false,
      locationDecided: false,
      // On by default. Existing links pick this up too, because saved links
      // are merged over these defaults when the store loads.
      blockAds: true,
    },
  };
}

// MIGRATIONS maps "state was version N" -> function that mutates state to version N+1.
const MIGRATIONS = {
  // 1 -> 2: nothing hibernates on its own by default; only the user hibernates
  // a link. Links saved with the old default ("idle" + keepAwake) never
  // actually hibernated, so switching them to "manual" changes no behavior.
  // A link whose user turned keepAwake off on purpose keeps its idle policy.
  1: (state) => {
    if (Array.isArray(state.links)) {
      state.links = state.links.map((l) => {
        const h = l && l.hibernate;
        if (h && h.policy === 'idle' && h.keepAwake !== false) return { ...l, hibernate: { ...h, policy: 'manual' } };
        return l;
      });
    }
    state.version = 2;
    return state;
  },
};

// The "hide blue ticks" option was removed; drop any saved value so it can
// not light up the WhatsApp toolbar button or linger in the file.
MIGRATIONS[2] = (state) => {
  if (Array.isArray(state.links)) {
    for (const l of state.links) {
      if (l && l.whatsapp && typeof l.whatsapp === 'object') delete l.whatsapp.hideBlueTicks;
    }
  }
  state.version = 3;
  return state;
};

// 3 -> 4: the default for NEW links is now "idle" (it was "manual", saved in
// every settings file). Links that already exist are not touched.
MIGRATIONS[3] = (state) => {
  if (state.settings && state.settings.defaultHibernate === 'manual') state.settings.defaultHibernate = 'idle';
  state.version = 4;
  return state;
};

function runMigrations(state) {
  let v = state.version || 1;
  while (MIGRATIONS[v]) {
    state = MIGRATIONS[v](state);
    v = state.version;
  }
  state.version = STORE_VERSION;
  return state;
}

function deepMerge(base, patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch === undefined ? base : patch;
  const out = { ...base };
  for (const key of Object.keys(patch)) {
    if (patch[key] && typeof patch[key] === 'object' && !Array.isArray(patch[key]) && base && typeof base[key] === 'object' && !Array.isArray(base[key])) {
      out[key] = deepMerge(base[key], patch[key]);
    } else {
      out[key] = patch[key];
    }
  }
  return out;
}

class Store {
  constructor() {
    this.filePath = path.join(app.getPath('userData'), 'store.json');
    this.state = defaultState();
    this._saveTimer = null;
    this._listeners = new Set();
    this.pendingToast = null;
  }

  load() {
    const bakPath = `${this.filePath}.bak`;
    const hasMain = fs.existsSync(this.filePath);
    const hasBak = fs.existsSync(bakPath);
    if (!hasMain && !hasBak) {
      this.state = defaultState();
      return this.state;
    }
    if (hasMain && this._loadFile(this.filePath)) return this.state;
    // Main file missing or bad (a crash mid-save can leave it all zero bytes):
    // try the copy made before the last save.
    const stamp = Date.now();
    const setAside = (from, suffix) => {
      try { fs.renameSync(from, path.join(app.getPath('userData'), `store.corrupt-${stamp}${suffix}.json`)); } catch (_e) { /* best effort */ }
    };
    if (hasMain) setAside(this.filePath, '');
    if (hasBak && this._loadFile(bakPath)) {
      this.pendingToast = { type: 'error', message: 'Your data file was damaged. My Apps loaded the backup copy from the last save.' };
      return this.state;
    }
    // Both bad: move the backup aside too, so later saves never overwrite it.
    if (hasBak) setAside(bakPath, '-bak');
    this.state = defaultState();
    this.pendingToast = { type: 'error', message: 'Your data file was corrupted and has been reset. A backup was saved next to it.' };
    return this.state;
  }

  // Reads and normalizes one store file into this.state. Returns false if it is unreadable.
  _loadFile(filePath) {
    try {
      let parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      parsed = runMigrations(parsed);
      // Defensive shape normalization in case of hand-edited/partial files.
      parsed.settings = deepMerge(defaultSettings(), parsed.settings || {});
      parsed.ui = deepMerge(defaultUi(), parsed.ui || {});
      parsed.groups = Array.isArray(parsed.groups) ? parsed.groups : [];
      parsed.links = Array.isArray(parsed.links) ? parsed.links.map((l) => fixLinkUserAgent(deepMerge(defaultLinkFields(), l))) : [];
      parsed.userscripts = Array.isArray(parsed.userscripts) ? parsed.userscripts : [];
      parsed.commands = Array.isArray(parsed.commands) ? parsed.commands : [];
      parsed.notes = parsed.notes && typeof parsed.notes === 'object' && !Array.isArray(parsed.notes) ? parsed.notes : {};
      parsed.customCss = cleanCustomCss(parsed.customCss);
      parsed.pendingPartitionCleanup = cleanPending(parsed.pendingPartitionCleanup);
      this.state = parsed;
      return true;
    } catch (_err) {
      return false;
    }
  }

  takePendingToast() {
    const t = this.pendingToast;
    this.pendingToast = null;
    return t;
  }

  onChange(listener) {
    this._listeners.add(listener);
    return () => this._listeners.delete(listener);
  }

  _notify() {
    for (const l of this._listeners) {
      try { l(this.state); } catch (_e) { /* ignore listener errors */ }
    }
  }

  save() {
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => this._writeNow(), 300);
    this._scheduleNotify();
  }

  saveImmediate() {
    if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = null; }
    this._writeNow();
    this._notify();
  }

  // Several store methods (e.g. ViewManager.activate updating both ui and a
  // link) call save() more than once in the same tick. Without batching,
  // each call synchronously pushed a full SHELL_STATE broadcast, causing the
  // renderer to fully rebuild the sidebar list multiple times for one user
  // action. Collapsing same-tick notifies into one microtask fixes that
  // without changing any calling code's behavior or ordering.
  _scheduleNotify() {
    if (this._notifyScheduled) return;
    this._notifyScheduled = true;
    queueMicrotask(() => {
      this._notifyScheduled = false;
      this._notify();
    });
  }

  _writeNow() {
    this._saveTimer = null;
    // Async, off the main/UI thread's synchronous call stack — this used to
    // use the *Sync fs calls, which block Electron's main process while it
    // writes, including the native input pump that delivers clicks to every
    // WebContentsView. A slow disk (AV scan, network drive) could stall a
    // click landing at the exact moment a save fires.
    // One write at a time: two at once would share the same .tmp file.
    this._writing = (this._writing || Promise.resolve()).then(async () => {
      try {
        if (fs.existsSync(this.filePath)) {
          try { await fs.promises.copyFile(this.filePath, `${this.filePath}.bak`); } catch (_e) { /* ignore */ }
        }
        const tmpPath = `${this.filePath}.tmp`;
        // fsync before rename: without it a crash or power cut can leave
        // store.json renamed in but full of zero bytes (seen on Windows).
        const fh = await fs.promises.open(tmpPath, 'w');
        try {
          await fh.writeFile(JSON.stringify(this.state, null, 2));
          await fh.sync();
        } finally {
          await fh.close();
        }
        await fs.promises.rename(tmpPath, this.filePath);
      } catch (err) {
        console.error('Failed to write store.json:', err);
      }
    });
  }

  getState() {
    return this.state;
  }

  // ---- links ----

  createLink(data) {
    const id = genId();
    const base = defaultLinkFields();
    const defPolicy = this.state.settings.defaultHibernate;
    if (['never', 'idle', 'manual'].includes(defPolicy)) base.hibernate.policy = defPolicy;
    // "Keep awake" wins over the idle timer, so an idle link must start without it.
    base.hibernate.keepAwake = base.hibernate.policy !== 'idle';
    base.navigation.openExternal = !!this.state.settings.openExternalLinksInBrowser;
    const merged = deepMerge(base, data || {});
    const groupId = merged.groupId || null;
    const order = this.state.links.filter((l) => l.groupId === groupId).length;
    const link = {
      ...merged,
      id,
      name: (merged.name || '').trim() || 'New link',
      url: merged.url || 'https://',
      groupId,
      order,
      partition: `persist:link-${id}`,
      createdAt: Date.now(),
      lastActiveAt: null,
    };
    fixLinkUserAgent(link);
    this.state.links.push(link);
    this.save();
    return link;
  }

  updateLink(id, patch) {
    const idx = this.state.links.findIndex((l) => l.id === id);
    if (idx === -1) return null;
    const existing = this.state.links[idx];
    const merged = deepMerge(existing, patch);
    merged.id = id;
    merged.partition = existing.partition; // never regenerated
    merged.name = (merged.name || '').trim() || existing.name || 'New link';
    fixLinkUserAgent(merged);
    this.state.links[idx] = merged;
    this.save();
    return merged;
  }

  deleteLink(id) {
    const idx = this.state.links.findIndex((l) => l.id === id);
    if (idx === -1) return null;
    const [removed] = this.state.links.splice(idx, 1);
    if (this.state.ui.lastActiveLinkId === id) this.state.ui.lastActiveLinkId = null;
    this._queuePartitionCleanup([removed]);
    this.save();
    return removed;
  }

  // Remember the session folders of removed links so the next start can
  // delete them. A partition another link still uses is never queued.
  _queuePartitionCleanup(removedLinks) {
    const inUse = new Set(this.state.links.map((l) => l.partition));
    const list = cleanPending(this.state.pendingPartitionCleanup).filter((p) => !inUse.has(p));
    for (const l of removedLinks) {
      if (l && l.partition && !inUse.has(l.partition) && !list.includes(l.partition)) list.push(l.partition);
    }
    this.state.pendingPartitionCleanup = list;
  }

  reorderLinks(orderedIds, groupId) {
    orderedIds.forEach((id, i) => {
      const link = this.state.links.find((l) => l.id === id);
      if (link) {
        link.order = i;
        if (groupId !== undefined) link.groupId = groupId;
      }
    });
    this.save();
    return this.state.links;
  }

  // ---- groups ----

  createGroup(data) {
    const id = genId();
    const order = this.state.groups.length;
    const group = {
      id,
      name: data.name || 'New group',
      order,
      collapsed: false,
      color: data.color || null,
    };
    this.state.groups.push(group);
    this.save();
    return group;
  }

  updateGroup(id, patch) {
    const idx = this.state.groups.findIndex((g) => g.id === id);
    if (idx === -1) return null;
    this.state.groups[idx] = { ...this.state.groups[idx], ...patch, id };
    this.save();
    return this.state.groups[idx];
  }

  deleteGroup(id, { deleteLinks = false } = {}) {
    const idx = this.state.groups.findIndex((g) => g.id === id);
    if (idx === -1) return null;
    const [removed] = this.state.groups.splice(idx, 1);
    if (deleteLinks) {
      const gone = this.state.links.filter((l) => l.groupId === id);
      this.state.links = this.state.links.filter((l) => l.groupId !== id);
      this._queuePartitionCleanup(gone);
    } else {
      this.state.links.forEach((l) => { if (l.groupId === id) l.groupId = null; });
    }
    this.save();
    return removed;
  }

  reorderGroups(orderedIds) {
    orderedIds.forEach((id, i) => {
      const g = this.state.groups.find((x) => x.id === id);
      if (g) g.order = i;
    });
    this.save();
    return this.state.groups;
  }

  // ---- settings / ui ----

  updateSettings(patch) {
    this.state.settings = deepMerge(this.state.settings, patch);
    this.save();
    return this.state.settings;
  }

  updateUi(patch) {
    this.state.ui = deepMerge(this.state.ui, patch);
    this.save();
    return this.state.ui;
  }

  exportJSON() {
    return JSON.stringify(this.state, null, 2);
  }

  importJSON(json) {
    const parsed = runMigrations(JSON.parse(json));
    parsed.settings = deepMerge(defaultSettings(), parsed.settings || {});
    parsed.ui = deepMerge(defaultUi(), parsed.ui || {});
    parsed.groups = Array.isArray(parsed.groups) ? parsed.groups : [];
    parsed.links = Array.isArray(parsed.links) ? parsed.links.map((l) => fixLinkUserAgent(deepMerge(defaultLinkFields(), l))) : [];
    parsed.userscripts = Array.isArray(parsed.userscripts) ? parsed.userscripts : [];
    parsed.commands = Array.isArray(parsed.commands) ? parsed.commands : [];
    parsed.notes = parsed.notes && typeof parsed.notes === 'object' && !Array.isArray(parsed.notes) ? parsed.notes : {};
    parsed.customCss = cleanCustomCss(parsed.customCss);
    // The pending list belongs to this PC, not to the file: keep ours, add
    // the links the import drops, and never remove a link the import brings back.
    const oldLinks = this.state.links;
    parsed.pendingPartitionCleanup = cleanPending(this.state.pendingPartitionCleanup);
    this.state = parsed;
    this._queuePartitionCleanup(oldLinks);
    this.saveImmediate();
    return this.state;
  }

  // ---- userscripts ----

  createUserscript(data) {
    const id = genId();
    const script = {
      id,
      name: ((data && data.name) || '').trim() || 'Untitled',
      matches: Array.isArray(data && data.matches) ? data.matches : [],
      code: (data && data.code) || '',
      enabled: data && data.enabled !== undefined ? !!data.enabled : true,
      createdAt: Date.now(),
    };
    this.state.userscripts.push(script);
    this.save();
    return script;
  }

  updateUserscript(id, patch) {
    const idx = this.state.userscripts.findIndex((u) => u.id === id);
    if (idx === -1) return null;
    const existing = this.state.userscripts[idx];
    const merged = { ...existing, ...patch, id };
    if (patch && patch.name !== undefined) merged.name = (patch.name || '').trim() || existing.name;
    this.state.userscripts[idx] = merged;
    this.save();
    return merged;
  }

  deleteUserscript(id) {
    const idx = this.state.userscripts.findIndex((u) => u.id === id);
    if (idx === -1) return null;
    const [removed] = this.state.userscripts.splice(idx, 1);
    this.save();
    return removed;
  }

  // ---- commands ----

  createCommand(data) {
    const id = genId();
    const cmd = {
      id,
      name: ((data && data.name) || '').trim() || 'Untitled',
      command: (data && data.command) || '',
      enabled: data && data.enabled !== undefined ? !!data.enabled : true,
      createdAt: Date.now(),
    };
    this.state.commands.push(cmd);
    this.save();
    return cmd;
  }

  updateCommand(id, patch) {
    const idx = this.state.commands.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    const existing = this.state.commands[idx];
    const merged = { ...existing, ...patch, id };
    if (patch && patch.name !== undefined) merged.name = (patch.name || '').trim() || existing.name;
    this.state.commands[idx] = merged;
    this.save();
    return merged;
  }

  deleteCommand(id) {
    const idx = this.state.commands.findIndex((c) => c.id === id);
    if (idx === -1) return null;
    const [removed] = this.state.commands.splice(idx, 1);
    this.save();
    return removed;
  }

  // ---- notes ----

  // One note per exact URL. Empty text removes the note.
  setNote(url, text) {
    if (typeof url !== 'string' || !url) return null;
    const trimmed = typeof text === 'string' ? text.trim() : '';
    if (trimmed) {
      this.state.notes[url] = { text: trimmed, updatedAt: Date.now() };
    } else {
      delete this.state.notes[url];
    }
    this.save();
    return this.state.notes[url] || null;
  }

  // ---- custom CSS ----

  // One stylesheet per domain. Empty text removes it.
  setCustomCss(host, css) {
    if (typeof host !== 'string' || !host) return null;
    const text = typeof css === 'string' ? css.slice(0, 200000) : '';
    if (text.trim()) {
      this.state.customCss[host] = { css: text, updatedAt: Date.now() };
    } else {
      delete this.state.customCss[host];
    }
    this.save();
    return this.state.customCss[host] || null;
  }
}

module.exports = { Store, genId, defaultLinkFields, defaultSettings, defaultUi };
