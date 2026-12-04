'use strict';

const { test, describe, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { install, freshUserData, stub } = require('./helpers/electronStub');
install();
const { Store } = require('../src/main/store');
const sc = require('../src/main/storageCleanup');

const A = 'link-11111111-1111-1111-1111-111111111111';
const B = 'link-22222222-2222-2222-2222-222222222222';
const C = 'link-33333333-3333-3333-3333-333333333333';
const linkFor = (dir) => ({ id: dir.slice(5), partition: `persist:${dir}` });

function makeDir(dir, files) {
  for (const [rel, bytes] of Object.entries(files)) {
    const f = path.join(stub.userData, 'Partitions', dir, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, Buffer.alloc(bytes));
  }
}
const exists = (dir, rel = '') => fs.existsSync(path.join(stub.userData, 'Partitions', dir, rel));

describe('storageCleanup.findLeftovers', () => {
  test('finds only app-made folders of links that are gone', () => {
    const out = sc.findLeftovers([A, B, 'link-not-a-uuid', 'other', C], [linkFor(A)]);
    assert.deepEqual(out, [B, C]);
  });

  test('never reports anything when there are no links (store failed to load)', () => {
    assert.deepEqual(sc.findLeftovers([A, B], []), []);
    assert.deepEqual(sc.findLeftovers([A, B], undefined), []);
  });
});

describe('storageCleanup.scan + cleanup', () => {
  beforeEach(() => { freshUserData(); });

  test('counts caches and deleted-link folders, never login data', async () => {
    makeDir(A, { 'Cache/Cache_Data/f': 1000, 'Code Cache/js/f': 500, 'Network/Cookies': 7000, 'IndexedDB/x': 7000 });
    makeDir(B, { 'Network/Cookies': 300 });
    const r = await sc.scan(stub.userData, [linkFor(A)], []);
    assert.equal(r.cacheBytes, 1500);
    assert.equal(r.leftoverBytes, 300);
    assert.equal(r.leftoverCount, 1);
    assert.equal(r.totalBytes, 1800);
  });

  test('cleanup clears caches through the session API and keeps login files', async () => {
    makeDir(A, { 'Cache/Cache_Data/f': 1000, 'Network/Cookies': 7000, 'Local Storage/x': 10, 'IndexedDB/x': 10 });
    makeDir(B, { 'Network/Cookies': 300 });
    makeDir(C, { 'Network/Cookies': 300 });
    const calls = [];
    const fakeSession = (name) => ({
      clearCache: async () => { calls.push(`${name}:cache`); },
      clearCodeCaches: async (o) => { calls.push(`${name}:code:${JSON.stringify(o)}`); },
      clearStorageData: () => { throw new Error('must not be called'); },
      clearData: () => { throw new Error('must not be called'); },
    });
    const res = await sc.cleanup({
      userData: stub.userData,
      links: [linkFor(A)],
      pending: [`persist:${C}`], // deleted in this run: wait for next start
      getSession: (p) => fakeSession(p),
      defaultSession: fakeSession('default'),
    });
    assert.deepEqual(calls.sort(), ['default:cache', 'default:code:{"urls":[]}', `persist:${A}:cache`, `persist:${A}:code:{"urls":[]}`].sort());
    assert.ok(exists(A, 'Network/Cookies'));
    assert.ok(exists(A, 'Local Storage/x'));
    assert.ok(exists(A, 'IndexedDB/x'));
    assert.ok(!exists(B), 'old deleted-link folder removed');
    assert.ok(exists(C), 'folder of a link deleted in this run waits for next start');
    assert.equal(res.waitingCount, 1);
    assert.equal(res.freedBytes, 300);
  });

  test('cleanup with zero links removes no folder', async () => {
    makeDir(A, { 'Network/Cookies': 10 });
    await sc.cleanup({ userData: stub.userData, links: [], pending: [], getSession: () => null, defaultSession: null });
    assert.ok(exists(A));
  });

  test('removePending deletes queued folders but keeps ones whose link is back', () => {
    makeDir(A, { 'Network/Cookies': 10 });
    makeDir(B, { 'Network/Cookies': 10 });
    const left = sc.removePending(stub.userData, [`persist:${A}`, `persist:${B}`, 'persist:../../evil'], [linkFor(B)]);
    assert.deepEqual(left, []);
    assert.ok(!exists(A));
    assert.ok(exists(B));
  });
});

describe('Store queues folders of removed links', () => {
  beforeEach(() => { freshUserData(); });

  test('deleteLink, deleteGroup(deleteLinks) and import all queue the gone partitions', () => {
    const s = new Store();
    s.load();
    const l1 = s.createLink({ name: '1', url: 'https://a.example' });
    const g = s.createGroup({ name: 'G' });
    const l2 = s.createLink({ name: '2', url: 'https://b.example', groupId: g.id });
    const l3 = s.createLink({ name: '3', url: 'https://c.example' });
    s.deleteLink(l1.id);
    assert.deepEqual(s.getState().pendingPartitionCleanup, [l1.partition]);
    s.deleteGroup(g.id, { deleteLinks: true });
    assert.deepEqual(s.getState().pendingPartitionCleanup, [l1.partition, l2.partition]);

    // Import a file that brings l1 back and drops l3.
    const file = JSON.parse(s.exportJSON());
    file.links = [{ ...l1 }];
    file.pendingPartitionCleanup = ['persist:link-99999999-9999-9999-9999-999999999999'];
    s.importJSON(JSON.stringify(file));
    assert.deepEqual(s.getState().pendingPartitionCleanup, [l2.partition, l3.partition]);
  });
});
