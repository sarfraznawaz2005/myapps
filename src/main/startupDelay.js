'use strict';

// When Windows starts the app at sign-in, pages and startup commands wait this
// long, so the app does not compete with Windows in its first moments.
const SIGN_IN_DELAY_MS = 5000;

// Ready when the wait is over or the user opens the window, whichever is first.
// With delayMs 0 (the user started the app) it is ready at once.
class StartupDelay {
  constructor(delayMs) {
    this._ready = !(delayMs > 0);
    this._waiting = [];
    this._timer = this._ready ? null : setTimeout(() => this.open(), delayMs);
  }

  whenReady(fn) { if (this._ready) fn(); else this._waiting.push(fn); }

  // The window was shown, or the wait is over. Safe to call every time.
  open() {
    if (this._ready) return;
    this._ready = true;
    clearTimeout(this._timer);
    for (const fn of this._waiting.splice(0)) fn();
  }

  // The app is quitting: nothing may start any more.
  cancel() {
    clearTimeout(this._timer);
    this._waiting = [];
  }
}

module.exports = { StartupDelay, SIGN_IN_DELAY_MS };
