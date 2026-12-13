'use strict';

const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { install } = require('./helpers/electronStub');
install();
const { appendCapped, safeUrl, MAX_BYTES } = require('../src/main/errorLog');

const buf = (s) => Buffer.from(s, 'utf8');

describe('errorLog: size limit', () => {
  test('appends when it fits', () => {
    assert.equal(appendCapped(buf('a\n'), 'b\n', 100).toString(), 'a\nb\n');
  });

  test('drops the oldest whole lines and never goes over the limit', () => {
    const old = buf('line1\nline2\nline3\nline4\n'); // 24 bytes
    const out = appendCapped(old, 'NEW\n', 26, 12).toString();
    assert.ok(Buffer.byteLength(out) <= 26);
    assert.ok(out.endsWith('NEW\n'));
    assert.ok(out.startsWith('line'), 'cut at a line break, not mid-line');
    assert.ok(!out.includes('line1'));
  });

  test('an entry bigger than the limit keeps only its end', () => {
    const out = appendCapped(buf('old\n'), 'x'.repeat(50) + 'END', 20, 10);
    assert.equal(out.length, 20);
    assert.ok(out.toString().endsWith('END'));
  });

  test('a full 1 MB log stays at or under 1 MB after many entries', () => {
    let log = Buffer.alloc(0);
    const entry = `[time] ERROR\n${'s'.repeat(5000)}\n\n`;
    for (let i = 0; i < 400; i++) log = appendCapped(log, entry);
    assert.ok(log.length <= MAX_BYTES);
    assert.ok(log.length > MAX_BYTES / 4);
  });
});

describe('errorLog: safeUrl', () => {
  test('keeps origin and path, drops query and hash (tokens)', () => {
    assert.equal(safeUrl('https://a.com/p/q?token=SECRET#x'), 'https://a.com/p/q');
  });
  test('non-web URLs show only the scheme', () => {
    assert.equal(safeUrl('file:///C:/x/error.html?url=y'), 'file:');
  });
  test('bad input gives an empty string', () => {
    assert.equal(safeUrl('not a url'), '');
  });
});
