'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { StartupDelay } = require('../src/main/startupDelay');

function delayed(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const d = new StartupDelay(5000);
  const seen = [];
  d.whenReady(() => seen.push('a'));
  d.whenReady(() => seen.push('b'));
  return { d, seen };
}

test('no delay: runs at once', () => {
  let ran = 0;
  new StartupDelay(0).whenReady(() => { ran += 1; });
  assert.equal(ran, 1);
});

test('delay: runs after the wait, once and in order', (t) => {
  const { d, seen } = delayed(t);
  t.mock.timers.tick(4999);
  assert.deepEqual(seen, []);
  t.mock.timers.tick(1);
  d.open();
  assert.deepEqual(seen, ['a', 'b']);
  d.whenReady(() => seen.push('late'));
  assert.deepEqual(seen, ['a', 'b', 'late']);
});

test('opening the window ends the wait', (t) => {
  const { d, seen } = delayed(t);
  t.mock.timers.tick(1000);
  d.open();
  assert.deepEqual(seen, ['a', 'b']);
  t.mock.timers.tick(10000);
  assert.deepEqual(seen, ['a', 'b']);
});

test('quitting during the wait starts nothing', (t) => {
  const { d, seen } = delayed(t);
  d.cancel();
  t.mock.timers.tick(10000);
  assert.deepEqual(seen, []);
});
