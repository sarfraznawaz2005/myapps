// Executed in the main world of web.whatsapp.com only (top frame), right after
// inject-main-world.js. Relies on window.__myapps from link-preload.js.
//
// Per-link WhatsApp extras. They are switched on from the toolbar button of
// the My Apps window (dialog-whatsapp.js), not from inside the page. Settings
// live on the link (link.whatsapp), so a standard and a business WhatsApp link
// each keep their own; they reach this script as config.whatsapp and as
// config updates. This script reports back which features could attach.
//
// Two kinds of feature:
//  - CSS only: the four "blur" options.
//  - Hooks into WhatsApp's own modules (found through window.require, the
//    loader WhatsApp Web itself uses): hide online status,
//    view statuses privately, restore deleted messages, online notifications.
//    WhatsApp renames its internals now and then, so each hook is looked up
//    by shape, can fail on its own, and the panel says so when it does.
(function () {
  if (window.__myappsWhatsapp) return;
  window.__myappsWhatsapp = true;

  var bridge = window.__myapps;
  if (!bridge) return;

  var BOOL_KEYS = ['blurNames', 'blurPhotos', 'blurMessages', 'blurRecent', 'hideOnline',
    'viewStatusPrivately', 'restoreDeleted', 'notifyOnline', 'resizableSidebar'];

  var settings = normalize((bridge.initialConfig || {}).whatsapp);
  var status = {}; // feature key -> 'ok' | 'missing'
  var lastStatusSignature = null;

  function normalize(s) {
    s = s || {};
    var out = { notifyContacts: Array.isArray(s.notifyContacts) ? s.notifyContacts.slice() : [] };
    BOOL_KEYS.forEach(function (k) { out[k] = !!s[k]; });
    out.sidebarWidth = typeof s.sidebarWidth === 'number' && s.sidebarWidth > 0 ? Math.round(s.sidebarWidth) : 0; // 0 = WhatsApp's own width
    return out;
  }

  // ---------------------------------------------------------------------
  // Blur (CSS only). Selectors are the least-stable part: WhatsApp changes
  // its markup. They are kept together here so they are easy to adjust.
  // Blurred text/photos clear while the pointer is over them.
  // ---------------------------------------------------------------------
  // A chat-list row. Hovering the row clears everything blurred inside it
  // (name, photo, last message) together, like a message row below.
  // Every chat-list selector below must start with CHAT_ROW (and none may use
  // an #id): an id outranks the row-hover rule, so that part would stay blurred.
  var CHAT_ROW = '[data-testid="cell-frame-container"]';

  var BLUR_SELECTORS = {
    blurNames: [
      // Chat list rows (normal list and Locked chats use the same row markup).
      CHAT_ROW + ' span[dir="auto"][title]',
      CHAT_ROW + ' [data-testid="cell-frame-title"]',
      '#main header [data-testid="conversation-info-header-chat-title"]',
      '#main header span[dir="auto"][title]',
      '#main [data-testid="author"]'
    ],
    blurPhotos: [
      // The avatar is the first column of a chat row (an <img>, or a default-user svg).
      CHAT_ROW + ' > div > div:first-child',
      '#main header img',
      '[data-testid="chatlist-header"] img',
      '[data-icon="default-user"]',
      '[data-icon="default-group"]'
    ],
    // A message and its time are separate elements. Hovering anywhere on the
    // message ROW clears all of them together (not each piece on its own).
    blurMessages: {
      rows: ['#main [role="row"]', '#main [data-id]'],
      targets: [
        '[data-testid="msg-container"]',
        '.message-in',
        '.message-out',
        '.copyable-text'
      ]
    },
    blurRecent: [
      CHAT_ROW + ' [data-testid="chat_cell_secondary_text"]',
      CHAT_ROW + ' [data-testid="cell-frame-secondary"]'
    ]
  };

  var blurStyle = null;
  function applyBlur() {
    var css = '';
    Object.keys(BLUR_SELECTORS).forEach(function (key) {
      if (!settings[key]) return;
      var group = BLUR_SELECTORS[key];
      if (Array.isArray(group)) {
        group.forEach(function (sel) {
          css += sel + '{filter:blur(5px)!important;transition:filter .15s;}' +
            sel + ':hover{filter:none!important;}';
          if (sel.indexOf(CHAT_ROW) === 0) {
            css += CHAT_ROW + ':hover' + sel.slice(CHAT_ROW.length) + '{filter:none!important;}';
          }
        });
        return;
      }
      group.rows.forEach(function (row) {
        group.targets.forEach(function (target) {
          css += row + ' ' + target + '{filter:blur(5px)!important;transition:filter .15s;}' +
            row + ':hover ' + target + '{filter:none!important;}';
        });
      });
    });
    if (!css) {
      if (blurStyle && blurStyle.parentNode) blurStyle.parentNode.removeChild(blurStyle);
      blurStyle = null;
      return;
    }
    if (!blurStyle) {
      blurStyle = document.createElement('style');
      blurStyle.id = '__myapps-wa-blur';
    }
    blurStyle.textContent = css;
    var parent = document.head || document.documentElement;
    if (blurStyle.parentNode !== parent) parent.appendChild(blurStyle);
  }

  // ---------------------------------------------------------------------
  // Resizable sidebar (CSS + a drag handle). The chat list sits in a box that
  // WhatsApp sizes itself (a share of the window). That box is the parent of
  // #side; the panels that open over it are [data-testid="drawer-left"]. Once the user drags, the chosen width is applied by a style rule
  // and saved on the link. Double-click the handle to go back to WhatsApp's width.
  // ---------------------------------------------------------------------
  var SIDEBAR_MIN = 240;
  var CHAT_MIN = 360; // room always left for the open chat
  var sidebarStyle = null;
  var sidebarHandle = null;
  var sidebarTimer = null;
  var sidebarDragging = false;

  function sidebarBox() {
    var side = document.getElementById('side');
    return side && side.parentElement;
  }
  function sidebarMax(box) {
    var parent = box.parentElement;
    var left = box.getBoundingClientRect().left - (parent ? parent.getBoundingClientRect().left : 0);
    return Math.max(SIDEBAR_MIN, (parent ? parent.getBoundingClientRect().width : window.innerWidth) - left - CHAT_MIN);
  }
  function clampSidebar(box, w) {
    return Math.round(Math.min(Math.max(w, SIDEBAR_MIN), sidebarMax(box)));
  }
  function setSidebarRule(width) {
    if (!width) {
      if (sidebarStyle && sidebarStyle.parentNode) sidebarStyle.parentNode.removeChild(sidebarStyle);
      sidebarStyle = null;
      return;
    }
    if (!sidebarStyle) {
      sidebarStyle = document.createElement('style');
      sidebarStyle.id = '__myapps-wa-sidebar';
    }
    // min() keeps the chat usable when the window is made smaller later.
    // The chat list box, and the panel that slides over it (Locked chats, Archived, Settings...)
    // so both have the same width. That panel also draws the thin line next to the chat.
    sidebarStyle.textContent = 'div:has(> #side),[data-testid="drawer-left"]{flex:0 0 min(' + width + 'px,calc(100vw - 424px))!important;' +
      'width:min(' + width + 'px,calc(100vw - 424px))!important;max-width:none!important;min-width:0!important;}';
    var parent = document.head || document.documentElement;
    if (sidebarStyle.parentNode !== parent) parent.appendChild(sidebarStyle);
  }
  function placeSidebarHandle() {
    var box = sidebarBox();
    if (!sidebarHandle) return;
    var r = box ? box.getBoundingClientRect() : null;
    if (!r || !r.width) { sidebarHandle.style.display = 'none'; return; }
    sidebarHandle.style.display = 'block';
    sidebarHandle.style.left = Math.round(r.right - 3) + 'px';
    sidebarHandle.style.top = Math.round(r.top) + 'px';
    sidebarHandle.style.height = Math.round(r.height) + 'px';
  }
  function makeSidebarHandle() {
    var h = document.createElement('div');
    h.id = '__myapps-wa-sidebar-handle';
    h.title = 'Drag to resize. Double-click to reset.';
    h.style.cssText = 'position:fixed;width:6px;cursor:col-resize;z-index:2147483000;background:transparent;transition:background .15s;';
    h.addEventListener('mouseenter', function () { h.style.background = 'rgba(128,128,128,.45)'; });
    h.addEventListener('mouseleave', function () { if (!sidebarDragging) h.style.background = 'transparent'; });
    h.addEventListener('dblclick', function () {
      settings.sidebarWidth = 0;
      setSidebarRule(0);
      setTimeout(placeSidebarHandle, 0);
      try { bridge.setWhatsappWidth(0); } catch (e) { /* bridge unavailable */ }
    });
    h.addEventListener('mousedown', function (down) {
      var box = sidebarBox();
      if (!box || down.button !== 0) return;
      down.preventDefault();
      sidebarDragging = true;
      h.style.background = 'rgba(128,128,128,.45)';
      var left = box.getBoundingClientRect().left;
      var width = settings.sidebarWidth;
      // Text must not get selected, and the page below must not eat the moves.
      var shield = document.createElement('div');
      shield.style.cssText = 'position:fixed;inset:0;z-index:2147483001;cursor:col-resize;';
      document.documentElement.appendChild(shield);
      function move(e) {
        width = clampSidebar(box, e.clientX - left);
        setSidebarRule(width);
        placeSidebarHandle();
      }
      function up() {
        window.removeEventListener('mousemove', move, true);
        window.removeEventListener('mouseup', up, true);
        if (shield.parentNode) shield.parentNode.removeChild(shield);
        sidebarDragging = false;
        h.style.background = 'transparent';
        if (width && width !== settings.sidebarWidth) {
          settings.sidebarWidth = width;
          try { bridge.setWhatsappWidth(width); } catch (e) { /* bridge unavailable */ }
        }
      }
      window.addEventListener('mousemove', move, true);
      window.addEventListener('mouseup', up, true);
    });
    return h;
  }
  function applySidebar() {
    if (!settings.resizableSidebar) {
      setSidebarRule(0);
      if (sidebarTimer) { clearInterval(sidebarTimer); sidebarTimer = null; }
      if (sidebarHandle && sidebarHandle.parentNode) sidebarHandle.parentNode.removeChild(sidebarHandle);
      sidebarHandle = null;
      delete status.resizableSidebar;
      return;
    }
    if (!sidebarBox()) { status.resizableSidebar = 'missing'; return; } // chat list not on screen yet
    status.resizableSidebar = 'ok';
    if (!sidebarDragging) setSidebarRule(settings.sidebarWidth);
    if (!sidebarHandle) sidebarHandle = makeSidebarHandle();
    if (!sidebarHandle.parentNode) document.documentElement.appendChild(sidebarHandle);
    placeSidebarHandle();
    // WhatsApp moves things around on its own (window resize, panels): keep the handle on the edge.
    if (!sidebarTimer) sidebarTimer = setInterval(function () { if (!sidebarDragging) placeSidebarHandle(); }, 500);
  }

  // ---------------------------------------------------------------------
  // Finding WhatsApp's internal modules
  // ---------------------------------------------------------------------
  function req(name) {
    try { return window.require(name); } catch (e) { return null; }
  }

  function moduleMap() {
    try {
      var dbg = req('__debug');
      return dbg && dbg.modulesMap ? dbg.modulesMap : {};
    } catch (e) { return {}; }
  }

  // Only modules WhatsApp has already loaded. Requiring one that is not ready
  // makes WhatsApp log errors ("unresolved dependencies") and can start
  // parts of the app early. A module that is not loaded yet is found on a retry.
  function isLoaded(map, name) {
    var m = map[name];
    return !!(m && m.factoryFinished && !m.hasError);
  }
  function reqLoaded(name) {
    return isLoaded(moduleMap(), name) ? req(name) : null;
  }

  var found = {};
  // Looks only at loaded modules whose NAME matches `hint`, then keeps the
  // first whose exports pass `test`.
  function findModule(key, hint, test) {
    if (found[key]) return found[key];
    var map = moduleMap();
    var names = Object.keys(map);
    for (var i = 0; i < names.length; i++) {
      if (!hint.test(names[i]) || !isLoaded(map, names[i])) continue;
      var mod = req(names[i]);
      var ok = false;
      try { ok = !!(mod && test(mod)); } catch (e) { ok = false; }
      if (ok) { found[key] = mod; return mod; }
    }
    return null;
  }

  // "I am online" / "I am offline". Returns { obj, avail, unavail }: the
  // object and the names of its two functions (the names changed over time).
  var findPresenceFns = function () {
    var m = reqLoaded('WAWebContactPresenceBridge'); // current versions
    if (m && typeof m.setPresenceAvailable === 'function' && typeof m.setPresenceUnavailable === 'function') {
      return { obj: m, avail: 'setPresenceAvailable', unavail: 'setPresenceUnavailable' };
    }
    m = findModule('presenceFns', /Presence/i, function (x) {
      return typeof x.sendPresenceAvailable === 'function' && typeof x.sendPresenceUnavailable === 'function';
    });
    if (!m) {
      var c = findModule('presenceFns2', /Presence/i, function (x) {
        return x.ChatPresence && typeof x.ChatPresence.sendPresenceAvailable === 'function';
      });
      m = c ? c.ChatPresence : null;
    }
    return m ? { obj: m, avail: 'sendPresenceAvailable', unavail: 'sendPresenceUnavailable' } : null;
  };
  // Asks WhatsApp to send us a contact's online state (takes a wid object).
  var findPresenceSubscribe = function () {
    var m = reqLoaded('WAWebContactPresenceBridge');
    return m && typeof m.subscribeUserPresence === 'function' ? m.subscribeUserPresence : null;
  };
  // Where WhatsApp keeps "mark this status as read": a module that exports
  // sendReadStatus itself (current versions), or a status model class with
  // it on its prototype (older versions). Try the exact name first so no
  // unrelated "Status" modules get loaded just to look at them.
  var findStatusFns = function () {
    return findModule('statusFns', /^WAWebContactStatusBridge$/, function (m) {
      return typeof m.sendReadStatus === 'function';
    }) || findModule('statusFns2', /Status.*Bridge/i, function (m) {
      return typeof m.sendReadStatus === 'function';
    });
  };
  var findStatusModel = function () {
    var m = findModule('statusModel', /StatusV3/i, function (x) {
      return x.default && x.default.prototype && typeof x.default.prototype.sendReadStatus === 'function';
    });
    return m ? m.default : null;
  };
  // WhatsApp's lists of messages, contacts and online states. Current
  // versions keep each in its own module; older ones had one WAWebCollections.
  // (Looking through every "Collection"/"Store" module instead made WhatsApp
  // log errors, so only these exact names are used.)
  var findCollections = function () {
    if (found.collections) return found.collections;
    var cols = null;
    var msg = reqLoaded('WAWebMsgCollection');
    if (msg && msg.MsgCollection) {
      var pres = reqLoaded('WAWebPresenceCollection');
      var con = reqLoaded('WAWebContactCollection');
      cols = { Msg: msg.MsgCollection, Presence: pres && pres.PresenceCollection, Contact: con && con.ContactCollection };
    } else {
      cols = reqLoaded('WAWebCollections');
    }
    if (!cols || !cols.Msg || typeof cols.Msg.on !== 'function') return null;
    if (cols.Presence && cols.Contact) found.collections = cols; // keep it only once complete
    return cols;
  };

  // ---------------------------------------------------------------------
  // Patching with restore
  // ---------------------------------------------------------------------
  var originals = []; // { obj, key, fn }
  function patch(obj, key, replacement) {
    for (var i = 0; i < originals.length; i++) {
      if (originals[i].obj === obj && originals[i].key === key) return true;
    }
    var fn = obj[key];
    try { obj[key] = replacement; } catch (e) { return false; }
    if (obj[key] !== replacement) return false;
    originals.push({ obj: obj, key: key, fn: fn });
    return true;
  }
  // Returns true only if something was actually put back.
  function unpatch(obj, key) {
    for (var i = 0; i < originals.length; i++) {
      if (originals[i].obj === obj && originals[i].key === key) {
        try { obj[key] = originals[i].fn; } catch (e) { /* ignore */ }
        originals.splice(i, 1);
        return true;
      }
    }
    return false;
  }
  function resolved() { return Promise.resolve(); }
  // The real function, even while it is patched.
  function original(obj, key) {
    for (var i = 0; i < originals.length; i++) {
      if (originals[i].obj === obj && originals[i].key === key) return originals[i].fn;
    }
    return obj[key];
  }
  function quiet(p) { if (p && typeof p.catch === 'function') p.catch(function () { /* ignore */ }); }

  // ---------------------------------------------------------------------
  // Hide online status
  // ---------------------------------------------------------------------
  var onlineTimer = null;
  function applyHideOnline() {
    var fns = findPresenceFns();
    if (settings.hideOnline) {
      if (!fns) { status.hideOnline = 'missing'; return; }
      status.hideOnline = patch(fns.obj, fns.avail, resolved) ? 'ok' : 'missing';
      // Say "offline" now, and again now and then in case WhatsApp announced
      // itself some other way (e.g. after the window regained focus).
      try { quiet(fns.obj[fns.unavail]()); } catch (e) { /* ignore */ }
      if (!onlineTimer) {
        onlineTimer = setInterval(function () {
          try { quiet(fns.obj[fns.unavail]()); } catch (e) { /* ignore */ }
        }, 5000);
      }
    } else {
      if (onlineTimer) { clearInterval(onlineTimer); onlineTimer = null; }
      // Announce "available" again only if we had been hiding it; otherwise
      // every unrelated settings change would flip the user to online.
      if (fns && unpatch(fns.obj, fns.avail)) {
        try { quiet(fns.obj[fns.avail]()); } catch (e) { /* ignore */ }
      }
      delete status.hideOnline;
    }
  }

  // ---------------------------------------------------------------------
  // View statuses privately
  // ---------------------------------------------------------------------
  function applyViewStatusPrivately() {
    var fns = findStatusFns();
    var model = findStatusModel();
    if (settings.viewStatusPrivately) {
      var patched = false;
      if (fns) patched = patch(fns, 'sendReadStatus', resolved) || patched;
      if (model) patched = patch(model.prototype, 'sendReadStatus', resolved) || patched;
      status.viewStatusPrivately = patched ? 'ok' : 'missing';
    } else {
      if (fns) unpatch(fns, 'sendReadStatus');
      if (model) unpatch(model.prototype, 'sendReadStatus');
      delete status.viewStatusPrivately;
    }
  }

  // ---------------------------------------------------------------------
  // Restore deleted messages. Copies of incoming text messages are kept in
  // MEMORY ONLY (never written to disk) and are gone when the app closes.
  // When someone deletes a message, the original text is shown under it.
  // ---------------------------------------------------------------------
  var MAX_CACHED = 3000;
  var textCache = new Map(); // message id -> text
  var deletedText = new Map(); // message id -> text of a message that was deleted
  var msgListeners = null;
  var restoreObserver = null;
  var restoreTimer = null;

  function msgId(msg) {
    return msg && msg.id && msg.id._serialized ? msg.id._serialized : null;
  }

  function onMsgAdd(msg) {
    var id = msgId(msg);
    if (!id || (msg.id && msg.id.fromMe)) return;
    if (msg.type === 'chat' && typeof msg.body === 'string' && msg.body) {
      textCache.set(id, msg.body);
    } else if (typeof msg.caption === 'string' && msg.caption) {
      textCache.set(id, msg.caption);
    } else {
      return;
    }
    if (textCache.size > MAX_CACHED) textCache.delete(textCache.keys().next().value);
  }

  function onMsgChange(msg) {
    var id = msgId(msg);
    if (!id || (msg.id && msg.id.fromMe)) return;
    var type = msg.type != null ? msg.type : msg.__x_type;
    if (type !== 'revoked') return;
    var text = textCache.get(id);
    if (!text && typeof msg.backupContent === 'string') text = msg.backupContent;
    if (!text) return;
    deletedText.set(id, text);
    scheduleRestoreScan();
  }

  function scheduleRestoreScan() {
    if (restoreTimer) return;
    restoreTimer = setTimeout(function () { restoreTimer = null; scanRestored(); }, 300);
  }

  function scanRestored() {
    if (!settings.restoreDeleted) return;
    deletedText.forEach(function (text, id) {
      var row = null;
      try { row = document.querySelector('[data-id="' + id.replace(/"/g, '') + '"]'); } catch (e) { /* bad id */ }
      if (!row || row.querySelector('.__myapps-restored')) return;
      var note = document.createElement('div');
      note.className = '__myapps-restored';
      note.style.cssText = 'margin:2px 12px 6px;padding:4px 8px;border-left:3px solid #e0a800;' +
        'background:rgba(224,168,0,.12);font-size:12.5px;line-height:1.35;white-space:pre-wrap;' +
        'word-break:break-word;color:inherit;';
      var label = document.createElement('div');
      label.textContent = 'Deleted message (restored by My Apps):';
      label.style.cssText = 'font-size:11px;opacity:.7;margin-bottom:2px;';
      var body = document.createElement('div');
      body.textContent = text; // text only: never HTML
      note.appendChild(label);
      note.appendChild(body);
      row.appendChild(note);
    });
  }

  function removeRestoredNotes() {
    var nodes = document.querySelectorAll('.__myapps-restored');
    for (var i = 0; i < nodes.length; i++) nodes[i].parentNode.removeChild(nodes[i]);
  }

  function applyRestoreDeleted() {
    var cols = findCollections();
    if (settings.restoreDeleted) {
      if (!cols) { status.restoreDeleted = 'missing'; return; }
      status.restoreDeleted = 'ok';
      if (!msgListeners) {
        msgListeners = { add: onMsgAdd, change: onMsgChange };
        try {
          cols.Msg.on('add', msgListeners.add);
          cols.Msg.on('change', msgListeners.change);
        } catch (e) { status.restoreDeleted = 'missing'; msgListeners = null; return; }
      }
      if (!restoreObserver && document.body) {
        restoreObserver = new MutationObserver(scheduleRestoreScan);
        restoreObserver.observe(document.body, { childList: true, subtree: true });
      }
      scheduleRestoreScan();
    } else {
      if (msgListeners && cols) {
        try {
          cols.Msg.off('add', msgListeners.add);
          cols.Msg.off('change', msgListeners.change);
        } catch (e) { /* ignore */ }
      }
      msgListeners = null;
      if (restoreObserver) { restoreObserver.disconnect(); restoreObserver = null; }
      removeRestoredNotes();
      textCache.clear();
      deletedText.clear();
      delete status.restoreDeleted;
    }
  }

  // ---------------------------------------------------------------------
  // Online notifications for contacts the user picked.
  //
  // WhatsApp only sends a contact's online state to a device that is online
  // itself. While WhatsApp is open and focused it is online anyway, so changes
  // come in live. In the background WhatsApp says "offline", so once a
  // minute we say "online" for a few seconds, ask for the contacts' states,
  // then say "offline" again. Invisible mode wins: then there is no check.
  // ---------------------------------------------------------------------
  var CHECK_MS = 60000;  // how often to check while WhatsApp is in the background
  var LISTEN_MS = 15000; // how long we stay online for one check (answers took up to ~7s in tests)
  var checkTimer = null;
  var listenTimer = null;
  var checking = false; // a check is running (going online, then listening)
  var presenceListener = null;
  var targets = new Map();   // presence id -> label for the notification
  var wasOnline = new Map(); // presence id -> last known online state
  var notifySeq = 0;

  function contactLabel(c) {
    return c && (c.formattedName || c.name || c.pushname || c.shortName) || '';
  }

  function activeHere() {
    return document.hasFocus() && document.visibilityState === 'visible';
  }

  // Online states come under the contact's "lid" id, not the phone number id.
  function toLid(wid) {
    if (!wid) return null;
    if (wid.server === 'lid') return wid;
    var api = reqLoaded('WAWebApiContact');
    try { return api && typeof api.getCurrentLid === 'function' ? api.getCurrentLid(wid) || null : null; } catch (e) { return null; }
  }

  function makeWid(serialized) {
    var f = reqLoaded('WAWebWidFactory');
    try { return f && typeof f.createWid === 'function' ? f.createWid(serialized) : null; } catch (e) { return null; }
  }

  // A typed entry is either a phone number or a contact name. A name takes
  // every contact with exactly that name (WhatsApp often keeps one under
  // the phone number and one under the lid); with no exact match, the first
  // contact whose name contains it.
  function resolveTargets(cols) {
    var out = new Map();
    var contacts = [];
    try { contacts = cols.Contact.getModelsArray(); } catch (e) { contacts = []; }
    function add(wid, label) {
      var lid = toLid(wid);
      if (lid && !out.has(lid.toString())) out.set(lid.toString(), { wid: lid, label: label });
    }
    settings.notifyContacts.forEach(function (entry) {
      var text = String(entry).trim();
      if (!text) return;
      if (/^[+\d\s()-]{7,}$/.test(text)) {
        var digits = text.replace(/\D/g, '');
        var c = null;
        try { c = cols.Contact.get(digits + '@c.us'); } catch (e) { c = null; }
        add(c ? c.id : makeWid(digits + '@c.us'), contactLabel(c) || text);
        return;
      }
      var lower = text.toLowerCase();
      var exact = [];
      var partial = null;
      contacts.forEach(function (c) {
        var names = [c.name, c.pushname, c.formattedName, c.shortName].filter(Boolean).map(function (n) { return String(n).toLowerCase(); });
        if (names.indexOf(lower) !== -1) exact.push(c);
        else if (!partial && names.some(function (n) { return n.indexOf(lower) !== -1; })) partial = c;
      });
      (exact.length ? exact : partial ? [partial] : []).forEach(function (c) {
        if (c.id && c.id.server !== 'g.us') add(c.id, contactLabel(c) || text);
      });
    });
    return out;
  }

  function onPresenceChange(model) {
    if (!model || !model.id) return;
    var id = model.id.toString();
    var target = targets.get(id);
    if (!target || !model.hasData) return; // no real answer from WhatsApp yet
    var online = !!model.isOnline;
    var before = wasOnline.get(id);
    wasOnline.set(id, online);
    if (online && before === false) {
      try {
        bridge.notify({
          notificationId: 'wa-online-' + (++notifySeq) + '-' + Date.now(),
          title: target.label + ' is online',
          options: { body: 'Seen online on WhatsApp', tag: 'wa-online-' + target.label }
        });
      } catch (e) { /* bridge unavailable */ }
    }
  }

  function goOffline() {
    var fns = findPresenceFns();
    if (fns && !activeHere()) {
      try { quiet(fns.obj[fns.unavail]()); } catch (e) { /* ignore */ }
    }
  }

  function runCheck() {
    var cols = findCollections();
    var fns = findPresenceFns();
    var subscribe = findPresenceSubscribe();
    if (!cols || !cols.Presence || !cols.Contact || !fns || !subscribe) return;
    targets = resolveTargets(cols);
    if (!targets.size || checking) return;
    var here = activeHere();
    if (!here && settings.hideOnline) return;
    // WhatsApp ignores the request until "online" has gone through, and the
    // answers take a few seconds. The listener reports them as they come;
    // the last pass catches any that changed without an event.
    checking = true;
    var goneOnline = here ? Promise.resolve() : new Promise(function (resolve) {
      try { Promise.resolve(original(fns.obj, fns.avail).call(fns.obj)).then(resolve, resolve); } catch (e) { resolve(); }
    });
    goneOnline.then(function () {
      if (!presenceListener) { checking = false; if (!here) goOffline(); return; } // switched off meanwhile
      targets.forEach(function (t, id) {
        if (!wasOnline.has(id)) wasOnline.set(id, false);
        try { quiet(subscribe(t.wid)); } catch (e) { /* ignore */ }
      });
      listenTimer = setTimeout(function () {
        listenTimer = null;
        checking = false;
        targets.forEach(function (_t, id) {
          try { onPresenceChange(cols.Presence.get(id)); } catch (e) { /* ignore */ }
        });
        if (!here) goOffline();
      }, LISTEN_MS);
    });
  }

  function stopNotifyOnline() {
    if (checkTimer) { clearInterval(checkTimer); checkTimer = null; }
    if (listenTimer) { clearTimeout(listenTimer); listenTimer = null; goOffline(); }
    checking = false;
    var cols = found.collections;
    if (presenceListener && cols && cols.Presence) {
      try { cols.Presence.off('change', presenceListener); } catch (e) { /* ignore */ }
    }
    presenceListener = null;
    targets = new Map();
    wasOnline.clear();
  }

  function applyNotifyOnline() {
    if (!settings.notifyOnline || !settings.notifyContacts.length) {
      stopNotifyOnline();
      if (settings.notifyOnline) status.notifyOnline = 'ok'; // on, but nobody picked yet
      else delete status.notifyOnline;
      return;
    }
    var cols = findCollections();
    if (!cols || !cols.Presence || !cols.Contact || !findPresenceFns() || !findPresenceSubscribe()) {
      status.notifyOnline = 'missing';
      return;
    }
    status.notifyOnline = 'ok';
    if (!presenceListener) {
      presenceListener = onPresenceChange;
      try { cols.Presence.on('change', presenceListener); } catch (e) { presenceListener = null; status.notifyOnline = 'missing'; return; }
    }
    if (!checkTimer) {
      checkTimer = setInterval(runCheck, CHECK_MS);
      runCheck();
    } else {
      targets = resolveTargets(cols); // the list may have changed
    }
  }

  // ---------------------------------------------------------------------
  // Apply everything. Hooks retry for a while because WhatsApp loads its
  // modules lazily, after our script has started.
  // ---------------------------------------------------------------------
  var retryTimer = null;
  var retryUntil = 0;

  // Tells the app which options could not attach (it shows a warning in the dialog).
  function reportStatus() {
    var signature = JSON.stringify(status);
    if (signature === lastStatusSignature) return;
    lastStatusSignature = signature;
    try { bridge.setWhatsappStatus(JSON.parse(signature)); } catch (e) { /* bridge unavailable */ }
  }

  function applyAll() {
    applyBlur();
    applySidebar();
    if (typeof window.require === 'function') {
      applyHideOnline();
      applyViewStatusPrivately();
      applyRestoreDeleted();
      applyNotifyOnline();
    } else {
      ['hideOnline', 'viewStatusPrivately', 'restoreDeleted', 'notifyOnline'].forEach(function (k) {
        if (settings[k]) status[k] = 'missing';
      });
    }
    reportStatus();
    var missing = Object.keys(status).some(function (k) { return status[k] === 'missing'; });
    if (missing && !retryTimer) {
      retryUntil = Date.now() + 120000;
      retryTimer = setInterval(function () {
        if (Date.now() > retryUntil) { clearInterval(retryTimer); retryTimer = null; return; }
        applyAll();
      }, 4000);
    } else if (!missing && retryTimer) {
      clearInterval(retryTimer);
      retryTimer = null;
    }
  }

  bridge.onConfigUpdate(function (cfg) {
    if (!cfg || !cfg.whatsapp) return;
    var next = normalize(cfg.whatsapp);
    var changed = JSON.stringify(next) !== JSON.stringify(settings);
    settings = next;
    if (changed) applyAll();
  });

  function start() {
    applyAll();
  }
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);
})();
