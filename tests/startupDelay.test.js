'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { StartupDelay, loadOneByOne, MAX_LOAD_MS, GAP_MS } = require('../src/main/startupDelay');

const flush = () => new Promise((resolve) => setImmediate(resolve));

function fakeViews() {
  const vm = new EventEmitter();
  vm.setMaxListeners(0);
  vm.started = [];
  vm.locked = false;
  vm.isLoaded = (id) => vm.started.includes(id);
  vm.getActiveId = () => null;
  vm.getView = () => null;
  vm.ensureView = (id) => { vm.started.push(id); return {}; };
  return vm;
}
const load = (vm, ids, extra = {}) => loadOneByOne({ viewManager: vm, ids, shouldLoad: () => true, isCancelled: () => false, ...extra });

test('no delay: everything runs at once', () => {
  const d = new StartupDelay(0);
  const seen = [];
  d.whenOpened(() => seen.push('opened'));
  d.whenDone(() => seen.push('done'));
  assert.deepEqual(seen, ['opened', 'done']);
});

test('delay: nothing runs before the wait is over, then each callback runs once', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = new StartupDelay(60000);
  const seen = [];
  d.whenDone(() => seen.push('done'));
  d.whenOpened(() => seen.push('opened'));
  t.mock.timers.tick(59999);
  assert.deepEqual(seen, []);
  t.mock.timers.tick(1);
  d.open();
  assert.deepEqual(seen, ['opened', 'done']);
});

test('opening the window early runs only the "opened" part; the rest still waits', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = new StartupDelay(60000);
  const seen = [];
  d.whenOpened(() => seen.push('opened'));
  d.whenDone(() => seen.push('done'));
  t.mock.timers.tick(5000);
  d.open();
  assert.deepEqual(seen, ['opened']);
  t.mock.timers.tick(55000);
  assert.deepEqual(seen, ['opened', 'done']);
});

test('quitting during the wait starts nothing', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = new StartupDelay(60000);
  const seen = [];
  d.whenDone(() => seen.push('done'));
  d.cancel();
  t.mock.timers.tick(60000);
  assert.deepEqual(seen, []);
});

test('links load one at a time; a page that never finishes does not block the rest', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const vm = fakeViews();
  load(vm, ['a', 'b', 'c']);
  await flush();
  assert.deepEqual(vm.started, ['a']);
  vm.emit('page-loaded', 'other');
  await flush();
  t.mock.timers.tick(GAP_MS);
  await flush();
  assert.deepEqual(vm.started, ['a']);
  vm.emit('page-loaded', 'a');
  await flush();
  t.mock.timers.tick(GAP_MS);
  await flush();
  assert.deepEqual(vm.started, ['a', 'b']);
  t.mock.timers.tick(MAX_LOAD_MS);
  await flush();
  t.mock.timers.tick(GAP_MS);
  await flush();
  assert.deepEqual(vm.started, ['a', 'b', 'c']);
  vm.emit('page-loaded', 'c');
  assert.equal(vm.listenerCount('page-loaded'), 0);
});

test('a locked app waits and continues after the unlock; skipped links are not loaded', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const vm = fakeViews();
  vm.locked = true;
  load(vm, ['a', 'b'], { shouldLoad: (id) => id !== 'a' });
  await flush();
  t.mock.timers.tick(10000);
  await flush();
  assert.deepEqual(vm.started, []);
  vm.locked = false;
  t.mock.timers.tick(10000);
  await flush();
  assert.deepEqual(vm.started, ['b']);
});
