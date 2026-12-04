'use strict';

// Every IPC channel name used by the app lives here so main and preload
// scripts never have to guess a string literal.

const APP_ID = 'com.myapps.desktopapp';
const STORE_VERSION = 3;

const TOOLBAR_HEIGHT = 40;
const SIDEBAR_MIN = 180;
const SIDEBAR_MAX = 420;
const SIDEBAR_COLLAPSED_WIDTH = 76;

// Shell (renderer) -> main, invoke (request/response)
const CH = {
  APP_GET_STATE: 'app:get-state',
  APP_QUIT: 'app:quit',
  APP_CHECK_UPDATE: 'app:check-update',
  UPDATE_STATE: 'update:state',
  UPDATE_DOWNLOAD: 'update:download',
  UPDATE_INSTALL: 'update:install',
  UPDATE_AUTO_CHECK: 'update:auto-check',
  UPDATE_OPEN_RELEASES: 'update:open-releases',
  APP_OPEN_EXTERNAL_URL: 'app:open-external-url',

  LINK_CREATE: 'link:create',
  LINK_UPDATE: 'link:update',
  LINK_DELETE: 'link:delete',
  LINK_REORDER: 'link:reorder',
  LINK_ACTIVATE: 'link:activate',
  LINK_HIBERNATE: 'link:hibernate',
  LINK_RELOAD: 'link:reload',
  LINK_CLEAR_DATA: 'link:clear-data',
  LINK_DEVTOOLS: 'link:devtools',
  LINK_ZOOM: 'link:zoom',
  LINK_VIEW_MODE: 'link:view-mode',
  LINK_DARK_MODE: 'link:dark-mode',
  LINK_WHATSAPP_GET: 'link:whatsapp-get',
  LINK_WHATSAPP_SET: 'link:whatsapp-set',
  LINK_WHATSAPP_STATUS: 'link:whatsapp-status',
  LINK_WHATSAPP_CHAT: 'link:whatsapp-chat',
  LINK_WHATSAPP_WIDTH: 'link:whatsapp-width',
  LINK_TEST_EXPERT_RULE: 'link:test-expert-rule',
  LINK_PICK_ELEMENT: 'link:pick-element',
  LINK_PROBE_URL: 'link:probe-url',
  LINK_FIND: 'link:find',
  LINK_FIND_STOP: 'link:find-stop',

  USERSCRIPT_CREATE: 'userscript:create',
  USERSCRIPT_UPDATE: 'userscript:update',
  USERSCRIPT_DELETE: 'userscript:delete',

  COMMAND_CREATE: 'command:create',
  COMMAND_UPDATE: 'command:update',
  COMMAND_DELETE: 'command:delete',

  NOTE_SET: 'note:set',
  CSS_SET: 'css:set',

  GROUP_CREATE: 'group:create',
  GROUP_UPDATE: 'group:update',
  GROUP_DELETE: 'group:delete',
  GROUP_REORDER: 'group:reorder',

  SETTINGS_UPDATE: 'settings:update',
  SETTINGS_EXPORT: 'settings:export',
  SETTINGS_IMPORT: 'settings:import',
  STORAGE_SCAN: 'storage:scan',
  STORAGE_CLEAN: 'storage:clean',

  DND_SET: 'dnd:set',

  DOWNLOADS_LIST: 'downloads:list',
  DOWNLOADS_ACT: 'downloads:act',
  DOWNLOADS_CLEAR: 'downloads:clear',
  PAGE_SCREENSHOT: 'page:screenshot',
  PAGE_PRINT: 'page:print',
  PAGE_PDF: 'page:pdf',

  NAV_GO: 'nav:go',
  NAV_NAVIGATE: 'nav:navigate',
  NAV_COPY_URL: 'nav:copy-url',
  NAV_FILL_WINDOW: 'nav:fill-window',
  NAV_OPEN_EXTERNAL: 'nav:open-external',

  METRICS_GET: 'metrics:get',
  MENU_LINK_CONTEXT: 'menu:link-context',
  LINK_PERMISSION_RESPOND: 'link:permission-respond',

  LOCK_STATUS: 'lock:status',
  LOCK_UNLOCK: 'lock:unlock',
  LOCK_NOW: 'lock:now',
  LOCK_SET: 'lock:set',
  LOCK_REMOVE: 'lock:remove',

  // Shell -> main, send (fire and forget)
  UI_LAYOUT: 'ui:layout',
  UI_MODAL_OPEN: 'ui:modal-open',
  UI_READY: 'ui:ready',
  UI_SIDEBAR_ACTION: 'ui:sidebar-action',
  UI_TOOLBAR_BUSY: 'ui:toolbar-busy',

  // Main -> shell
  SHELL_STATE: 'shell:state',
  SHELL_UNREAD: 'shell:unread',
  SHELL_AGGREGATE: 'shell:aggregate',
  SHELL_NAV: 'shell:nav',
  SHELL_LINK_STATUS: 'shell:link-status',
  SHELL_FAVICON: 'shell:favicon',
  SHELL_AUDIO: 'shell:audio',
  SHELL_ACTIVE: 'shell:active',
  SHELL_TOAST: 'shell:toast',
  SHELL_OPEN_DIALOG: 'shell:open-dialog',
  SHELL_PERMISSION_PROMPT: 'shell:permission-prompt',
  SHELL_FIND_RESULT: 'shell:find-result',
  SHELL_LOCK: 'shell:lock',
  SHELL_SIDEBAR_HIDDEN: 'shell:sidebar-hidden',
  SHELL_DOWNLOADS: 'shell:downloads',

  // Link preload -> main
  LINK_BOOTSTRAP: 'link:bootstrap',
  LINK_BADGE: 'link:badge',
  LINK_EXPERT: 'link:expert',
  LINK_NOTIFICATION: 'link:notification',
  LINK_PICKED_ELEMENT: 'link:picked-element',
  LINK_GET_LOCATION: 'link:get-location',

  // Password manager: link preload -> main
  PM_LIST: 'pm:list',
  PM_FILL: 'pm:fill',
  PM_CAPTURE: 'pm:capture',
  PM_PENDING_TAKE: 'pm:pending-take',
  PM_PENDING_COMMIT: 'pm:pending-commit',
  PM_PENDING_DISCARD: 'pm:pending-discard',
  // Password manager: shell (settings dialog) -> main
  PM_MANAGE_LIST: 'pm:manage-list',
  PM_DELETE: 'pm:delete',
  PM_CLEAR_ALL: 'pm:clear-all',
  PM_UNNEVER: 'pm:unnever',
  PM_KEY_SET: 'pm:key-set',
  PM_KEY_CLEAR: 'pm:key-clear',

  // Main -> link preload
  LINK_CONFIG: 'link:config',
  LINK_NOTIF_CLICK_PREFIX: 'link:notif-click:',
  LINK_START_PICKER: 'link:start-picker',
  LINK_STOP_PICKER: 'link:stop-picker',
  LINK_MEDIA_PAUSE: 'link:media-pause',
  LINK_MEDIA_RESUME: 'link:media-resume',
};

function notifClickChannel(linkId) {
  return `${CH.LINK_NOTIF_CLICK_PREFIX}${linkId}`;
}

// Ordered title regexes, first capturing group = unread count.
const TITLE_UNREAD_PATTERNS = [
  /^\((\d+)\)/,
  /\((\d+)\)\s*$/,
  /^(\d+)\s*[·•-]/,
  // Catch-all: a parenthesized number anywhere in the title. Needed for
  // titles like Gmail's "Inbox (3) - user@gmail.com - Gmail", where the
  // count sits mid-string and none of the anchored patterns above match.
  /\((\d+)\)/,
];

// \b (word boundary) so "unread" doesn't match inside an unrelated compound
// word like Gmail's own favicon filename ("unreadcountfavicon"), which
// contains that text on every load regardless of the real count.
const FAVICON_UNREAD_KEYWORDS = /\b(unread|unseen|alert|new)\b/i;
const FAVICON_READ_KEYWORDS = /\b(seen|read|default)\b/i;

module.exports = {
  APP_ID,
  STORE_VERSION,
  TOOLBAR_HEIGHT,
  SIDEBAR_MIN,
  SIDEBAR_MAX,
  SIDEBAR_COLLAPSED_WIDTH,
  CH,
  notifClickChannel,
  TITLE_UNREAD_PATTERNS,
  FAVICON_UNREAD_KEYWORDS,
  FAVICON_READ_KEYWORDS,
};
