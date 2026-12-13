'use strict';

// Error and crash log: <userData>/logs/errors.log. Plain text, local only,
// never sent anywhere. The file never grows past MAX_BYTES: when the next
// entry would not fit, the oldest entries are dropped first.
//
// What it records:
// - uncaught errors and unhandled promise rejections in the main process
// - crashed/killed page processes (render-process-gone) and other child
//   processes (GPU, utility: child-process-gone)
// - a previous run that did not close normally. A native crash of the main
//   process (like the mobile-view crash fixed in viewManager.js) kills the app
//   before any JS can run, so it is found on the next start instead: a marker
//   file exists while the app runs and is removed on a normal exit.

const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const MAX_BYTES = 1024 * 1024; // hard limit for errors.log
const KEEP_BYTES = 512 * 1024; // what is kept of the old entries when trimming
const MAX_ENTRY_BYTES = 16 * 1024; // one entry (a long stack) is cut to this

let logPath = null;
let markerPath = null;

// URLs can carry tokens in their query or hash, so only origin + path are logged.
function safeUrl(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'http:' || u.protocol === 'https:' ? `${u.origin}${u.pathname}` : u.protocol;
  } catch (_e) {
    return '';
  }
}

function describe(value) {
  if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
  if (typeof value === 'string') return value;
  try { return JSON.stringify(value); } catch (_e) { return String(value); }
}

// Text of the new log file: `existing` with `entry` added at the end, never
// over `max` bytes. Old entries are dropped from the start, cut at a line break.
function appendCapped(existing, entry, max = MAX_BYTES, keep = KEEP_BYTES) {
  let text = Buffer.from(entry, 'utf8');
  if (text.length > max) text = text.subarray(text.length - max);
  if (existing.length + text.length <= max) return Buffer.concat([existing, text]);
  let start = Math.max(0, existing.length - Math.min(keep, max - text.length));
  const nl = existing.indexOf(0x0a, start);
  start = nl === -1 ? existing.length : nl + 1;
  return Buffer.concat([existing.subarray(start), text]);
}

function write(kind, message) {
  if (!logPath) return;
  try {
    let body = String(message);
    if (Buffer.byteLength(body, 'utf8') > MAX_ENTRY_BYTES) body = `${body.slice(0, MAX_ENTRY_BYTES)}\n[cut]`;
    const entry = `[${new Date().toISOString()}] ${kind} (v${app.getVersion()})\n${body}\n\n`;
    let existing = Buffer.alloc(0);
    try { existing = fs.readFileSync(logPath); } catch (_e) { /* no file yet */ }
    if (existing.length + Buffer.byteLength(entry, 'utf8') <= MAX_BYTES) {
      fs.appendFileSync(logPath, entry);
    } else {
      fs.writeFileSync(logPath, appendCapped(existing, entry));
    }
  } catch (_e) { /* logging must never break the app */ }
}

function removeMarker() {
  try { if (markerPath) fs.rmSync(markerPath, { force: true }); } catch (_e) { /* ignore */ }
}

// Call once, early, in the single running instance (before whenReady is fine).
function init() {
  if (logPath) return;
  const dir = path.join(app.getPath('userData'), 'logs');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (_e) { /* write() then fails quietly */ }
  logPath = path.join(dir, 'errors.log');
  markerPath = path.join(dir, 'running.marker');

  if (fs.existsSync(markerPath)) {
    let started = '';
    try { started = fs.readFileSync(markerPath, 'utf8').trim(); } catch (_e) { /* ignore */ }
    write('PREVIOUS RUN ENDED UNEXPECTEDLY',
      `The app did not close normally${started ? ` (that run started ${started})` : ''}.\n`
      + 'Cause: a crash, the app was force-closed, or Windows shut down.');
  }
  try { fs.writeFileSync(markerPath, new Date().toISOString()); } catch (_e) { /* ignore */ }

  // Monitor only: Electron still handles the error the way it did before.
  process.on('uncaughtExceptionMonitor', (err, origin) => write(`UNCAUGHT ${origin}`, describe(err)));
  process.on('unhandledRejection', (reason) => write('UNHANDLED REJECTION', describe(reason)));

  app.on('render-process-gone', (_e, wc, details) => {
    if (details && details.reason === 'clean-exit') return;
    let where = '';
    try { where = safeUrl(wc.getURL()); } catch (_err) { /* ignore */ }
    write('PAGE PROCESS GONE', `reason=${details && details.reason} exitCode=${details && details.exitCode}${where ? ` page=${where}` : ''}`);
  });
  app.on('child-process-gone', (_e, details) => {
    if (!details || details.reason === 'clean-exit') return;
    write('CHILD PROCESS GONE', `type=${details.type} reason=${details.reason} exitCode=${details.exitCode}${details.name ? ` name=${details.name}` : ''}`);
  });

  // A normal exit removes the marker. app.exit() skips will-quit, so the
  // process 'exit' event covers that path.
  app.on('will-quit', removeMarker);
  process.on('exit', removeMarker);
}

module.exports = { init, write, appendCapped, safeUrl, MAX_BYTES };
