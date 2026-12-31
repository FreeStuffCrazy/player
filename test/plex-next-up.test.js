import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlexLibrary } from '../plex-library.js';
import { createBriefCache } from '../brief-cache.js';

test('after the last episode of a season comes the first of the next', async t => {
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const episode = (ratingKey, parentIndex, index) => ({ ratingKey, type: 'episode', title: `S${parentIndex}E${index}`, parentIndex, index });
  const seasons = { 11: [episode('111', 1, 1), episode('112', 1, 2)], 12: [episode('121', 2, 1)] };
  let last = '112', season = '11';
  globalThis.fetch = async value => {
    const { pathname } = new URL(value);
    const metadata = pathname === '/status/sessions/history/all'
      ? [{ type: 'episode', ratingKey: last, parentKey: `/library/metadata/${season}`, grandparentKey: '/library/metadata/1', grandparentTitle: 'Show', viewedAt: 5 }]
      : pathname === '/library/metadata/1/allLeaves' ? [episode('101', 0, 1), ...seasons[11], ...seasons[12]]
        : seasons[/^\/library\/metadata\/(\d+)\/children$/.exec(pathname)?.[1]] ?? [];
    return Response.json({ MediaContainer: { Metadata: metadata } });
  };
  const library = createPlexLibrary({ plexUrl: 'http://plex.example', token: 't', clientId: 'c', productName: 'p' });
  assert.deepEqual((await library.continueWatchingForAccount('1')).map(e => [e.ratingKey, e.showTitle]), [['121', 'Show']]);
  last = '111';
  assert.deepEqual((await library.continueWatchingForAccount('1')).map(e => e.ratingKey), ['112']);
  last = '121'; season = '12';
  assert.deepEqual(await library.continueWatchingForAccount('1'), []);
});

test('an expensive answer is kept for a moment and shared, a failure is not', async () => {
  let clock = 0, asked = 0, fail = false;
  const cache = createBriefCache({ ttlMs: 100, maximum: 2, now: () => clock });
  const load = async () => { asked++; if (fail) throw new Error('down'); return asked; };
  assert.deepEqual(await Promise.all([cache.get('a', load), cache.get('a', load)]), [1, 1]);
  clock = 99; assert.equal(await cache.get('a', load), 1);
  clock = 200; assert.equal(await cache.get('a', load), 2);
  await cache.get('b', load); await cache.get('c', load); // 'a' makes room
  fail = true;
  await assert.rejects(cache.get('a', load));
  fail = false;
  assert.equal(await cache.get('a', load), 6);
});
