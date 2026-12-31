'use strict';

// When Windows starts the app at sign-in, everything heavy waits this long, so
// the app does not compete with Windows and the other startup programs.
const SIGN_IN_DELAY_MS = 30000;
const MAX_LOAD_MS = 20000; // a page that never finishes must not hold up the rest
const GAP_MS = 2000; // pages keep working for a moment after they report "loaded"
const LOCKED_RETRY_MS = 2000;

// Two moments:
//  - opened: the user opened the window, or the wait is over (whichever is first)
//  - done: the wait is over
// With delayMs 0 (the user started the app) both have already happened.
class StartupDelay {
  constructor(delayMs) {
    this.isDelayed = delayMs > 0;
    this._opened = !this.isDelayed;
    this._done = !this.isDelayed;
    this._onOpened = [];
    this._onDone = [];
    this._timer = this.isDelayed ? setTimeout(() => this._finish(), delayMs) : null;
  }

  whenOpened(fn) { if (this._opened) fn(); else this._onOpened.push(fn); }

  whenDone(fn) { if (this._done) fn(); else this._onDone.push(fn); }

  // The window was shown. Safe to call every time.
  open() {
    if (this._opened) return;
    this._opened = true;
    for (const fn of this._onOpened.splice(0)) fn();
  }

  _finish() {
    this.open();
    this._done = true;
    for (const fn of this._onDone.splice(0)) fn();
  }

  // The app is quitting: nothing may start any more.
  cancel() {
    if (this._timer) clearTimeout(this._timer);
    this._onOpened = [];
    this._onDone = [];
    this.cancelled = true;
  }
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Resolves when the link's page has loaded, its view is gone, or MAX_LOAD_MS passed.
// A failed page counts too: its error page also reports "page-loaded".
function pageSettled(viewManager, id) {
  return new Promise((resolve) => {
    const events = ['page-loaded', 'crash', 'hibernated'];
    let timer = null;
    const finish = () => {
      clearTimeout(timer);
      for (const e of events) viewManager.removeListener(e, onEvent);
      resolve();
    };
    const onEvent = (eventId) => { if (eventId === id) finish(); };
    for (const e of events) viewManager.on(e, onEvent);
    timer = setTimeout(finish, MAX_LOAD_MS);
  });
}

// Loads links in the background, each one after the previous has finished.
// shouldLoad(id) is asked right before each load, as the link may have changed.
async function loadOneByOne({ viewManager, ids, shouldLoad, isCancelled }) {
  const activeId = viewManager.getActiveId();
  const active = activeId ? viewManager.getView(activeId) : null;
  if (active && !active.webContents.isDestroyed() && active.webContents.isLoading()) {
    await pageSettled(viewManager, activeId);
    await sleep(GAP_MS);
  }
  for (const id of ids) {
    // Nothing can load while the app is locked: carry on after the unlock.
    while (viewManager.locked && !isCancelled()) await sleep(LOCKED_RETRY_MS);
    if (isCancelled()) return;
    if (viewManager.isLoaded(id) || !shouldLoad(id)) continue;
    const settled = pageSettled(viewManager, id);
    if (!viewManager.ensureView(id)) continue;
    await settled;
    await sleep(GAP_MS);
  }
}

module.exports = { StartupDelay, loadOneByOne, SIGN_IN_DELAY_MS, MAX_LOAD_MS, GAP_MS };
