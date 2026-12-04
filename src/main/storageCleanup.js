'use strict';

const fs = require('fs');
const path = require('path');

// Disk cleanup for the per-link session folders under <userData>/Partitions.
//
// SAFETY RULE: this module must never remove anything that keeps a link
// signed in or remembers a site choice. It only touches:
//   1. The HTTP cache ("Cache") and the compiled-script cache ("Code Cache")
//      of each session, through Electron's own clearCache()/clearCodeCaches().
//      Chrome's "Cached images and files" removes the same data. Cookies,
//      Local Storage, IndexedDB, Service Worker registrations + CacheStorage
//      and everything else stay.
//   2. Whole folders of links that were DELETED from My Apps. Their links are
//      gone, so nothing can still use them.
// Site permissions (camera, mic, location) live in store.json, not here.

// Only folders the app itself made (`persist:link-<uuid>`) are ever removed.
const LINK_DIR = /^link-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CACHE_DIRS = ['Cache', 'Code Cache'];

function partitionsRoot(userData) {
  return path.join(userData, 'Partitions');
}

// 'persist:link-<id>' -> 'link-<id>'. Anything else -> null.
function dirNameOf(partition) {
  if (typeof partition !== 'string' || !partition.startsWith('persist:')) return null;
  const name = partition.slice('persist:'.length);
  return LINK_DIR.test(name) ? name : null;
}

function keptDirs(links) {
  return new Set((links || []).map((l) => dirNameOf(l.partition)).filter(Boolean));
}

// Folders of deleted links. Returns nothing when there are no links at all:
// a store.json that failed to load also has zero links, and then every
// folder would look "deleted" — that must never wipe all logins.
function findLeftovers(dirNames, links) {
  if (!Array.isArray(links) || links.length === 0) return [];
  const keep = keptDirs(links);
  return dirNames.filter((d) => LINK_DIR.test(d) && !keep.has(d));
}

async function dirSize(p) {
  let entries;
  try {
    entries = await fs.promises.readdir(p, { withFileTypes: true });
  } catch (_e) {
    return 0;
  }
  let total = 0;
  for (const e of entries) {
    const full = path.join(p, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) {
      total += await dirSize(full);
    } else {
      try { total += (await fs.promises.stat(full)).size; } catch (_e) { /* gone or locked */ }
    }
  }
  return total;
}

async function listDirs(root) {
  try {
    return (await fs.promises.readdir(root, { withFileTypes: true }))
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch (_e) {
    return [];
  }
}

function cacheDirsFor(userData, links) {
  const roots = [userData]; // the app's own default session
  for (const name of keptDirs(links)) roots.push(path.join(partitionsRoot(userData), name));
  const out = [];
  for (const r of roots) for (const c of CACHE_DIRS) out.push(path.join(r, c));
  return out;
}

// How much space a cleanup would free right now.
async function scan(userData, links, pending) {
  let cacheBytes = 0;
  for (const d of cacheDirsFor(userData, links)) cacheBytes += await dirSize(d);
  const pendingSet = new Set((pending || []).map(dirNameOf).filter(Boolean));
  const leftovers = findLeftovers(await listDirs(partitionsRoot(userData)), links);
  // Links deleted while the app is open: their session may still be in use,
  // so their folder is removed on the next start instead, not now.
  let leftoverBytes = 0;
  let leftoverCount = 0;
  let waitingCount = 0;
  for (const d of leftovers) {
    if (pendingSet.has(d)) { waitingCount++; continue; }
    leftoverCount++;
    leftoverBytes += await dirSize(path.join(partitionsRoot(userData), d));
  }
  return { cacheBytes, leftoverBytes, leftoverCount, waitingCount, totalBytes: cacheBytes + leftoverBytes };
}

// Frees the space reported by scan(). getSession(partition) must return the
// Electron session for a link partition; defaultSession is the app's own.
// Returns { freedBytes, waitingCount }.
async function cleanup({ userData, links, pending, getSession, defaultSession }) {
  const before = await scan(userData, links, pending);
  const pendingSet = new Set((pending || []).map(dirNameOf).filter(Boolean));

  const sessions = [defaultSession, ...(links || []).filter((l) => dirNameOf(l.partition)).map((l) => getSession(l.partition))];
  for (const ses of sessions) {
    if (!ses) continue;
    try { await ses.clearCache(); } catch (_e) { /* ignore */ }
    try { await ses.clearCodeCaches({ urls: [] }); } catch (_e) { /* ignore */ }
  }

  // Leftovers of links deleted in an earlier run were never opened in this
  // run, so nothing holds their files. Ones deleted in this run stay for
  // the next start (removePending below).
  const leftovers = findLeftovers(await listDirs(partitionsRoot(userData)), links);
  for (const d of leftovers) {
    if (pendingSet.has(d)) continue;
    try { await fs.promises.rm(path.join(partitionsRoot(userData), d), { recursive: true, force: true }); } catch (_e) { /* ignore */ }
  }

  const after = await scan(userData, links, pending);
  return { freedBytes: Math.max(0, before.totalBytes - after.totalBytes), waitingCount: after.waitingCount };
}

// Called once at startup, BEFORE any link session exists, so no file is in
// use. Removes the folders of links deleted in the last run. A folder whose
// link is back (for example after an import) is kept. Returns the list of
// partitions that could not be removed yet.
function removePending(userData, pending, links) {
  const keep = keptDirs(links);
  const left = [];
  for (const partition of pending || []) {
    const name = dirNameOf(partition);
    if (!name || keep.has(name)) continue;
    try {
      fs.rmSync(path.join(partitionsRoot(userData), name), { recursive: true, force: true });
    } catch (_e) {
      left.push(partition);
    }
  }
  return left;
}

module.exports = { scan, cleanup, removePending, findLeftovers, dirNameOf, LINK_DIR };
