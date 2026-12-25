'use strict';

const { TITLE_UNREAD_PATTERNS, FAVICON_UNREAD_KEYWORDS, FAVICON_READ_KEYWORDS } = require('./constants');

// Per-link latched signal state. Precedence, once a higher-trust signal has
// ever fired, it wins outright forever after (mirrors MyOutlook/main.js).
// Rank 1 expert > 2 badge > 3 title > 4 favicon.
class UnreadTracker {
  constructor(store) {
    this.store = store;
    this.map = new Map(); // linkId -> raw signal state
    this._listeners = new Set();
    this._last = new Map(); // linkId -> the result last sent to listeners
  }

  onChange(fn) {
    this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit(linkId) {
    const effective = this.get(linkId);
    // Pages report the same title or badge again and again: no news, no work.
    const key = `${effective.count}|${effective.activity}|${effective.source}|${effective.stale}`;
    if (this._last.get(linkId) === key) return;
    this._last.set(linkId, key);
    for (const fn of this._listeners) {
      try { fn(linkId, effective); } catch (_e) { /* ignore */ }
    }
  }

  _linkConfig(linkId) {
    const link = this.store.getState().links.find((l) => l.id === linkId);
    return link || null;
  }

  _ensure(linkId) {
    if (!this.map.has(linkId)) {
      this.map.set(linkId, {
        expert: { seen: false, count: null, activity: false },
        badge: { seen: false, count: null },
        title: { seen: false, count: null, matchedOnce: false },
        favicon: { seen: false, activity: false },
        notified: false,
        stale: false,
        lastLoadTs: Date.now(),
      });
    }
    return this.map.get(linkId);
  }

  remove(linkId) {
    this.map.delete(linkId);
    this._last.delete(linkId);
  }

  clear() {
    this.map.clear();
    this._last.clear();
  }

  markLoaded(linkId) {
    const s = this._ensure(linkId);
    s.lastLoadTs = Date.now();
  }

  setStale(linkId, stale) {
    const s = this._ensure(linkId);
    s.stale = !!stale;
    this._emit(linkId);
  }

  reportExpert(linkId, { count, presence }) {
    const link = this._linkConfig(linkId);
    if (!link || !link.unread.enabled || !link.unread.expert.enabled) return;
    const s = this._ensure(linkId);
    s.expert.seen = true;
    if (link.unread.expert.mode === 'presence') {
      s.expert.activity = !!presence;
      s.expert.count = null;
    } else {
      s.expert.count = typeof count === 'number' ? count : null;
      s.expert.activity = (s.expert.count || 0) > 0;
    }
    this._emit(linkId);
  }

  reportBadge(linkId, count) {
    const link = this._linkConfig(linkId);
    if (!link || !link.unread.enabled || !link.unread.badge.enabled) return;
    const s = this._ensure(linkId);
    s.badge.seen = true;
    s.badge.count = typeof count === 'number' ? count : null;
    this._emit(linkId);
  }

  reportTitle(linkId, title) {
    const link = this._linkConfig(linkId);
    if (!link || !link.unread.enabled || link.unread.title.mode === 'off') return;
    const s = this._ensure(linkId);
    const patterns = link.unread.title.regex
      ? [new RegExp(link.unread.title.regex)]
      : TITLE_UNREAD_PATTERNS;
    let count = null;
    let matched = false;
    for (const re of patterns) {
      const m = String(title || '').match(re);
      if (m && m[1] !== undefined) { count = parseInt(m[1], 10); matched = true; break; }
    }
    // Update on every title change, including when the count disappears
    // (read) — a title.seen guard that only fired on a match left old
    // counts stuck forever once the page's title went back to normal.
    s.title.seen = true;
    s.title.count = count;
    // Only latch title as the winning source once it has actually matched a
    // pattern at least once. Without this, services whose title never
    // contains a count (e.g. Gmail) would flip title.seen on the very first
    // (non-matching) title change and permanently block the favicon signal
    // below it in the precedence chain, per link, for the rest of the session.
    if (matched) s.title.matchedOnce = true;
    this._emit(linkId);
  }

  reportFavicon(linkId, favicons) {
    const link = this._linkConfig(linkId);
    if (!link || !link.unread.enabled || link.unread.favicon.mode === 'off') return;
    const s = this._ensure(linkId);
    const text = (favicons || []).join(' ').toLowerCase();
    if (FAVICON_UNREAD_KEYWORDS.test(text)) {
      s.favicon.seen = true;
      s.favicon.activity = true;
      this._emit(linkId);
    } else if (FAVICON_READ_KEYWORDS.test(text)) {
      s.favicon.seen = true;
      s.favicon.activity = false;
      this._emit(linkId);
    }
  }

  // A real page/service-worker notification is strong direct evidence that
  // something new arrived, even for services this app has no count/DOM
  // signal configured for. Lowest precedence: any real signal above it wins.
  reportNotified(linkId) {
    const link = this._linkConfig(linkId);
    if (!link || !link.unread.enabled) return;
    const s = this._ensure(linkId);
    s.notified = true;
    this._emit(linkId);
  }

  // Called when the user actually opens/focuses the link — treat that as
  // "seen it", same as clicking into an inbox clears its dot.
  clearNotified(linkId) {
    const s = this.map.get(linkId);
    if (!s || !s.notified) return;
    s.notified = false;
    this._emit(linkId);
  }

  // Effective, precedence-resolved unread state for a link.
  get(linkId) {
    const link = this._linkConfig(linkId);
    const s = this.map.get(linkId);
    if (!link || !link.unread.enabled || !s) {
      return { count: null, activity: false, source: null, stale: false };
    }
    let result;
    if (s.expert.seen) {
      result = { count: s.expert.count, activity: s.expert.activity, source: 'expert' };
    } else if (s.badge.seen) {
      result = { count: s.badge.count, activity: s.badge.count === null ? true : s.badge.count > 0, source: 'badge' };
    } else if (s.title.matchedOnce) {
      result = { count: s.title.count, activity: (s.title.count || 0) > 0, source: 'title' };
    } else if (s.favicon.seen) {
      result = { count: null, activity: s.favicon.activity, source: 'favicon' };
    } else if (s.notified) {
      result = { count: null, activity: true, source: 'notified' };
    } else {
      result = { count: null, activity: false, source: null };
    }
    result.stale = s.stale;
    return result;
  }

  getAll() {
    // The caller now holds a fresh copy, which can differ from the last sent
    // results (a link's unread setting changed), so the next result is sent.
    this._last.clear();
    const out = {};
    for (const [linkId] of this.map) out[linkId] = this.get(linkId);
    return out;
  }
}

module.exports = { UnreadTracker };
