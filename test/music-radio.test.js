import test from 'node:test';
import assert from 'node:assert/strict';
import { mixRadio, RADIO_SIZE, OWN_TRACKS, PER_SIMILAR } from '../public/music-radio.js';

const tracks = (prefix, n) => Array.from({ length: n }, (_, i) => ({ ratingKey: `${prefix}${i + 1}`, title: `${prefix} ${i + 1}`, type: 'track' }));
const fixed = () => { let n = 0; return () => [0.31, 0.77, 0.05, 0.52, 0.93, 0.18, 0.64, 0.41][n++ % 8]; };

test('radio begins with a track by the artist and mixes in tracks by similar artists', () => {
  const list = mixRadio({ artistTracks: tracks('a', 20), similarTracks: [tracks('b', 10), tracks('c', 10), tracks('d', 10)], random: fixed() });
  assert.ok(list[0].ratingKey.startsWith('a'), 'the first is the artist\'s own');
  assert.ok(list.length > 20 && list.length <= RADIO_SIZE);
  const bySource = prefix => list.filter(track => track.ratingKey.startsWith(prefix)).length;
  assert.ok(bySource('a') <= OWN_TRACKS + 1, 'the artist is not the whole station');
  for (const prefix of ['b', 'c', 'd']) {
    assert.ok(bySource(prefix) > 0 && bySource(prefix) <= PER_SIMILAR, `${prefix}: some, but not all of a similar artist`);
  }
});

test('each track appears once, even when artists share tracks', () => {
  const shared = tracks('a', 5);
  const list = mixRadio({ artistTracks: shared, similarTracks: [shared, tracks('b', 3)], random: fixed() });
  assert.equal(new Set(list.map(track => track.ratingKey)).size, list.length);
});

test('radio is only as long as the size asked for, and copes with little to play', () => {
  assert.equal(mixRadio({ artistTracks: tracks('a', 50), similarTracks: Array.from({ length: 20 }, (_, i) => tracks(`s${i}`, 10)), size: 10 }).length, 10);
  assert.deepEqual(mixRadio({ artistTracks: [], similarTracks: [] }), []);
  const onlySimilar = mixRadio({ artistTracks: [], similarTracks: [tracks('b', 3)], random: fixed() });
  assert.equal(onlySimilar.length, 3, 'with no tracks of its own, the similar artists\' alone');
  assert.deepEqual(mixRadio({ artistTracks: tracks('a', 1), similarTracks: [] }).map(track => track.ratingKey), ['a1']);
  assert.equal(mixRadio({ artistTracks: [{ title: 'no key' }, ...tracks('a', 2)], similarTracks: [null] .filter(Boolean) }).length, 2, 'items without a key are skipped');
});

test('a different roll gives a different station', () => {
  const a = mixRadio({ artistTracks: tracks('a', 20), similarTracks: [tracks('b', 10)], random: () => 0.1 });
  const b = mixRadio({ artistTracks: tracks('a', 20), similarTracks: [tracks('b', 10)], random: () => 0.9 });
  assert.notDeepEqual(a.map(track => track.ratingKey), b.map(track => track.ratingKey));
});

import { gatherRadio, RADIO_KEEP_PLAYED } from '../public/music-radio.js';

test('radio can be told which tracks not to play again', () => {
  const list = mixRadio({ artistTracks: tracks('a', 20), similarTracks: [tracks('b', 6)], exclude: ['a1', 'a2', 'b1', 'b2', 'b3'], random: fixed() });
  assert.ok(list.every(track => !['a1', 'a2', 'b1', 'b2', 'b3'].includes(track.ratingKey)));
  assert.ok(list.length > 5);
  assert.deepEqual(mixRadio({ artistTracks: tracks('a', 2), exclude: ['a1', 'a2'] }), [], 'nothing new to add');
  assert.deepEqual(mixRadio({ artistTracks: tracks('a', 2), exclude: [1] }).map(track => track.ratingKey).sort(), ['a1', 'a2'], 'keys compared as text');
});

test('gathering a radio reads the artist and its similar artists through the pages\' routes', async () => {
  const asked = [];
  const fetchJson = async url => {
    asked.push(url);
    if (url === '/api/library/show/100/episodes') return tracks('a', 8);
    if (url === '/api/library/similar/100') return { sections: [{ title: 'Similar', items: [{ ratingKey: '101' }, { ratingKey: '102' }] }, { title: 'Sonic', items: [{ ratingKey: '103' }] }] };
    if (url === '/api/library/show/101/episodes') return tracks('b', 5);
    if (url === '/api/library/show/102/episodes') throw new Error('gone');
    if (url === '/api/library/show/103/episodes') return [{ ratingKey: 'm1', type: 'movie' }, ...tracks('c', 3)];
    throw new Error(`unexpected ${url}`);
  };
  const list = await gatherRadio({ fetchJson, artistKey: '100', random: fixed() });
  assert.ok(list[0].ratingKey.startsWith('a'));
  assert.ok(list.some(track => track.ratingKey.startsWith('b')) && list.some(track => track.ratingKey.startsWith('c')), 'similar artists are in');
  assert.ok(!list.some(track => track.ratingKey === 'm1'), 'only tracks');
  assert.deepEqual(asked.sort(), ['/api/library/show/100/episodes', '/api/library/show/101/episodes', '/api/library/show/102/episodes', '/api/library/show/103/episodes', '/api/library/similar/100']);
  // The artist alone, when the similar artists cannot be read.
  const alone = await gatherRadio({ fetchJson: async url => { if (url.includes('similar')) throw new Error('no'); return tracks('a', 4); }, artistKey: '100' });
  assert.equal(alone.length, 4);
  // And a top-up skips what is queued.
  const more = await gatherRadio({ fetchJson, artistKey: '100', exclude: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'], size: RADIO_SIZE, random: fixed() });
  assert.ok(more.every(track => !/^a[1-7]$/.test(track.ratingKey)));
  assert.equal(RADIO_SIZE, 40);
  assert.equal(RADIO_KEEP_PLAYED, 10);
});

import { gatherAlbumRadio, pickSeeds, ALBUM_SEEDS } from '../public/music-radio.js';

const album = tracks('al', 10);
const similarFor = lists => async url => {
  const key = url.split('/').pop();
  if (!(key in lists)) throw new Error('unavailable');
  return lists[key];
};

test('seeds are spread along the album and never more than asked for', () => {
  const seeds = pickSeeds(tracks('t', 10));
  assert.equal(seeds.length, ALBUM_SEEDS);
  assert.deepEqual(seeds, ['t1', 't3', 't5', 't7', 't9']);
  assert.deepEqual(pickSeeds(tracks('t', 3)), ['t1', 't2', 't3']);
  assert.deepEqual(pickSeeds([]), []);
});

test('an album radio begins with an album track and carries on with tracks that sound like it', async () => {
  const fetchJson = similarFor({ al1: tracks('x', 20), al3: tracks('y', 20), al5: tracks('z', 20), al7: [], al9: tracks('w', 20) });
  const list = await gatherAlbumRadio({ fetchJson, albumTracks: album, random: fixed() });
  assert.ok(list[0].ratingKey.startsWith('al'), 'the first is from the album');
  for (const prefix of ['x', 'y', 'z', 'w']) assert.ok(list.some(track => track.ratingKey.startsWith(prefix)), `${prefix}: some tracks that sound like it`);
  assert.equal(new Set(list.map(track => track.ratingKey)).size, list.length, 'each track once');
});

test('later, an album radio is made from the seeds alone and leaves out what is already queued', async () => {
  const fetchJson = similarFor({ al1: tracks('x', 10), al5: tracks('y', 10) });
  const list = await gatherAlbumRadio({ fetchJson, seedKeys: ['al1', 'al5'], exclude: ['x1', 'x2', 'y1'], random: fixed() });
  assert.ok(list.length > 0);
  assert.ok(!list.some(track => ['x1', 'x2', 'y1'].includes(track.ratingKey)));
  assert.ok(!list.some(track => track.ratingKey.startsWith('al')), 'no album tracks without the album');
});

test('a source with nothing that sounds alike falls back to the artist\'s radio', async () => {
  const fetchJson = async url => {
    if (url.startsWith('/api/library/similar-tracks/')) return [];
    if (url === '/api/library/show/ar1/episodes') return tracks('own', 30);
    if (url === '/api/library/similar/ar1') return { sections: [] };
    return [];
  };
  const list = await gatherAlbumRadio({ fetchJson, albumTracks: album, artistKey: 'ar1', random: fixed() });
  assert.ok(list.some(track => track.ratingKey.startsWith('al')));
  assert.ok(list.some(track => track.ratingKey.startsWith('own')), 'the artist fills the rest');
  assert.equal(new Set(list.map(track => track.ratingKey)).size, list.length);
});

test('without an artist to fall back on, the album alone is still a queue', async () => {
  const list = await gatherAlbumRadio({ fetchJson: async () => [], albumTracks: album, random: fixed() });
  assert.equal(list.length, album.length);
});

test('lists of similar tracks that overlap each still give their share', () => {
  const same = tracks('s', 40);
  const list = mixRadio({ artistTracks: [], similarTracks: [same, same, same, same, same], random: fixed() });
  assert.equal(list.length, 5 * PER_SIMILAR, 'every list adds its own tracks, not only the first');
  assert.equal(new Set(list.map(track => track.ratingKey)).size, list.length);
});

test('tracks an artist has beyond the share taken are still free for the similar lists', () => {
  const own = tracks('a', OWN_TRACKS + 6);
  const list = mixRadio({ artistTracks: own, similarTracks: [own], random: fixed() });
  assert.ok(list.length > OWN_TRACKS + 1, 'the artist\'s leftover tracks can come from a similar list');
  assert.equal(new Set(list.map(track => track.ratingKey)).size, list.length);
});

import { gatherMore, createBackoff, rememberKeys, MIN_SIMILAR, RADIO_REMEMBER } from '../public/music-radio.js';

const counting = (answer) => { const urls = []; const fetchJson = async url => { urls.push(url); return answer(url); }; fetchJson.urls = urls; return fetchJson; };

test('a seed that fails, and replies that are not lists of tracks, are left out without breaking the radio', async () => {
  const fetchJson = async url => {
    const key = url.split('/').pop();
    if (key === 'al1') throw new Error('unavailable');
    if (key === 'al3') return null;
    if (key === 'al5') return { not: 'a list' };
    if (key === 'al7') return [{ ratingKey: 'm1', type: 'movie' }, null, { type: 'track' }, { ratingKey: 'ok1', type: 'track' }];
    return [];
  };
  const list = await gatherAlbumRadio({ fetchJson, albumTracks: album, random: fixed() });
  assert.ok(list.some(track => track.ratingKey === 'ok1'), 'the good track from a mixed reply is kept');
  assert.ok(!list.some(track => track.ratingKey === 'm1' || track.ratingKey == null), 'movies and keyless items are not');
  assert.ok(list.some(track => track.ratingKey.startsWith('al')), 'the album is still there');
});

test('with enough that sounds alike, the artist is not asked at all', async () => {
  const fetchJson = counting(url => (url.startsWith('/api/library/similar-tracks/') ? tracks('x', 30) : []));
  const list = await gatherAlbumRadio({ fetchJson, albumTracks: album, artistKey: 'ar1', random: fixed() });
  assert.ok(list.filter(track => track.ratingKey.startsWith('x')).length >= MIN_SIMILAR);
  assert.ok(!fetchJson.urls.some(url => url.includes('/show/ar1') || url.includes('/similar/ar1')), 'no artist radio requests');
});

test('a top-up asks for at most the usual number of seeds, however many are stored', async () => {
  const fetchJson = counting(() => []);
  await gatherAlbumRadio({ fetchJson, seedKeys: ['1', '2', '3', '4', '5', '6', '7', '8'], random: fixed() });
  assert.equal(fetchJson.urls.filter(url => url.startsWith('/api/library/similar-tracks/')).length, ALBUM_SEEDS);
});

test('gatherMore asks like the radio it is for: seeds for an album radio, the artist for an artist radio', async () => {
  const album = counting(() => []);
  await gatherMore({ radio: { seedKeys: ['5'], artistKey: 'ar1' }, fetchJson: album, random: fixed() });
  assert.ok(album.urls.includes('/api/library/similar-tracks/5'));
  const artist = counting(url => (url === '/api/library/show/ar1/episodes' ? tracks('own', 5) : []));
  const list = await gatherMore({ radio: { artistKey: 'ar1' }, fetchJson: artist, random: fixed() });
  assert.ok(artist.urls.includes('/api/library/show/ar1/episodes'));
  assert.ok(!artist.urls.some(url => url.includes('similar-tracks')), 'an artist radio does not ask for similar tracks');
  assert.ok(list.length > 0);
  assert.deepEqual(await gatherMore({ radio: { seedKeys: ['5'] }, fetchJson: async () => [], random: fixed() }), [], 'an album radio with no artist and nothing similar has nothing to add');
});

test('a radio that found nothing is left alone for a while, then asked again', () => {
  let time = 1000;
  const backoff = createBackoff({ now: () => time, ms: 30000 });
  assert.equal(backoff.active(), false);
  backoff.hit();
  assert.equal(backoff.active(), true);
  time += 29999;
  assert.equal(backoff.active(), true);
  time += 2;
  assert.equal(backoff.active(), false, 'after the wait it asks again');
  backoff.hit(); backoff.clear();
  assert.equal(backoff.active(), false, 'finding something ends the wait');
});

test('a radio remembers what it queued, oldest forgotten first, so a top-up does not queue it again', () => {
  const seen = new Set();
  rememberKeys(seen, [1, 2, 3], 5);
  rememberKeys(seen, ['4', '5', '6', '7'], 5);
  assert.deepEqual([...seen], ['3', '4', '5', '6', '7']);
  rememberKeys(seen, ['3'], 5);
  assert.deepEqual([...seen], ['4', '5', '6', '7', '3'], 'seeing a track again makes it the newest');
  assert.equal(RADIO_REMEMBER, 300);
});

test('tracks that left the window are not queued again by a later top-up', async () => {
  const seen = rememberKeys(new Set(), ['x1', 'x2', 'x3']);
  const fetchJson = similarFor({ al1: tracks('x', 12) });
  const list = await gatherAlbumRadio({ fetchJson, seedKeys: ['al1'], exclude: [...seen], random: fixed() });
  assert.ok(list.length > 0 && list.every(track => !['x1', 'x2', 'x3'].includes(track.ratingKey)));
});

import { createRadioFeeder } from '../public/music-radio.js';

const seedLists = (lists) => { const urls = []; const fetchJson = async url => { urls.push(url); const key = url.split('/').pop(); return url.includes('similar-tracks') ? (lists[key] ?? []) : []; }; fetchJson.urls = urls; return fetchJson; };
const artistAsked = fetchJson => fetchJson.urls.some(url => url.includes('/show/ar1') || url.includes('/similar/ar1'));
const distinct = (prefix, n) => tracks(prefix, n);

test('the artist is asked when fewer than MIN_SIMILAR tracks that sound alike came back, and not at MIN_SIMILAR', async () => {
  assert.equal(MIN_SIMILAR, 10);
  const run = async (counts) => {
    const lists = {}; counts.forEach((n, i) => { lists[`s${i + 1}`] = distinct(`p${i}_`, n); });
    const fetchJson = seedLists(lists);
    await gatherAlbumRadio({ fetchJson, seedKeys: ['s1', 's2', 's3', 's4', 's5'], artistKey: 'ar1', random: fixed() });
    return artistAsked(fetchJson);
  };
  assert.equal(await run([2, 2, 2, 2, 2]), false, 'ten that sound alike are enough');
  assert.equal(await run([3, 2, 2, 2, 1]), false, 'ten again, spread differently');
  assert.equal(await run([2, 2, 2, 2, 1]), true, 'nine are not');
  assert.equal(await run([1, 1, 1, 1, 1]), true, 'one from each seed is not');
  assert.equal(await run([40, 40, 40, 40, 40]), false, 'plenty of them');
});

test('a radio feeder asks for more, leaving out what is queued, waiting, or was queued before', async () => {
  // Four candidates, all of which a seed would give: only the one neither remembered nor queued can come back.
  const fetchJson = seedLists({ s1: distinct('x', 4) });
  const feeder = createRadioFeeder({ fetchJson, random: fixed() });
  feeder.remember(['x1', 'x2']);
  const got = await feeder.more({ seedKeys: ['s1'] }, { queued: ['x3'], recent: [] });
  assert.equal(got.repeats, false);
  assert.deepEqual(got.tracks.map(track => track.ratingKey), ['x4'], 'not what it remembered, nor what is queued');
});

test('a radio feeder that finds nothing waits, then asks again; the end of the queue never waits', async () => {
  let time = 0;
  const fetchJson = seedLists({});
  const feeder = createRadioFeeder({ fetchJson, backoff: createBackoff({ now: () => time, ms: 30000 }), random: fixed() });
  const radio = { seedKeys: ['s1'] };
  const first = await feeder.more(radio, {});
  assert.deepEqual(first.tracks, []);
  const asked = fetchJson.urls.length;
  assert.ok(asked >= 2, 'it tried twice (the second allowing repeats)');
  assert.equal(await feeder.more(radio, {}), null, 'while waiting it does not ask');
  assert.equal(fetchJson.urls.length, asked, 'and makes no requests');
  const forced = await feeder.more(radio, { force: true });
  assert.deepEqual(forced.tracks, []);
  assert.ok(fetchJson.urls.length > asked, 'the end of the queue asks anyway');
  time += 30001;
  assert.notEqual(await feeder.more(radio, {}), null, 'after the wait it asks again');
});

test('a radio feeder that found something is not made to wait', async () => {
  let time = 0;
  const fetchJson = seedLists({ s1: distinct('x', 5) });
  const feeder = createRadioFeeder({ fetchJson, backoff: createBackoff({ now: () => time, ms: 30000 }), random: fixed() });
  assert.ok((await feeder.more({ seedKeys: ['s1'] }, {})).tracks.length > 0);
  assert.notEqual(await feeder.more({ seedKeys: ['s1'] }, {}), null);
});

test('a small library that has run dry repeats tracks, leaving out only the ones just played', async () => {
  const fetchJson = seedLists({ s1: distinct('x', 3) });
  const feeder = createRadioFeeder({ fetchJson, random: fixed() });
  const got = await feeder.more({ seedKeys: ['s1'] }, { queued: ['x1', 'x2', 'x3'], recent: ['x1'] });
  assert.equal(got.repeats, true);
  assert.deepEqual(got.tracks.map(track => track.ratingKey).sort(), ['x2', 'x3']);
});
