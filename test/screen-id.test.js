import test from 'node:test';
import assert from 'node:assert/strict';
import { screenFor, owner, inSession } from '../screen-id.js';
import { createPlaybackSessions } from '../playback-sessions.js';
import { createWatchTimeMeter } from '../watch-time-meter.js';

const FRONT = 'front-screen-0001';
const REAR = 'rear-screen-00002';

test('a screen is named by header or query, and only a well-formed name counts', () => {
  assert.equal(screenFor({ headers: { 'x-player-screen': FRONT } }), FRONT);
  assert.equal(screenFor({ headers: {}, query: { screen: REAR } }), REAR);
  assert.equal(screenFor({ headers: { 'x-player-screen': 'a#b' } }), null);
  assert.equal(screenFor({ headers: { 'x-player-screen': 'short' } }), null);
  assert.equal(screenFor({ headers: {}, query: { screen: ['x'.repeat(10), 'y'.repeat(10)] } }), null);
  assert.equal(screenFor({ headers: {} }), null);
  assert.equal(screenFor(null), null);
});

test('an owner is the session on a screen, and a session spans its screens', () => {
  assert.equal(owner('s1', FRONT), `s1#${FRONT}`);
  assert.equal(owner('s1', null), 's1');
  assert.equal(owner(null, FRONT), null);
  assert.ok(inSession('s1', 's1'));
  assert.ok(inSession(`s1#${FRONT}`, 's1'));
  assert.ok(!inSession('s10#abc', 's1'));
  assert.ok(!inSession('s1', null));
});

test('two screens of one session keep separate streams; each is replaced only by itself', async () => {
  const stopped = [];
  const sessions = createPlaybackSessions({ stop: async active => stopped.push(active.sessionId) });
  const start = (screen, id) => sessions.run(owner('s1', screen), async state => {
    await sessions.stopState(state);
    state.active = { sessionId: id };
  });
  await start(FRONT, 'front-1');
  await start(REAR, 'rear-1');
  assert.deepEqual(stopped, []);
  assert.ok(sessions.ownsInSession('s1', 'front-1'));
  assert.ok(sessions.ownsInSession('s1', 'rear-1'));
  assert.ok(!sessions.ownsInSession('s2', 'front-1'));
  await start(FRONT, 'front-2');
  assert.deepEqual(stopped, ['front-1']);
  assert.ok(sessions.ownsInSession('s1', 'rear-1'));
  await sessions.stopSession('s1');
  assert.deepEqual(stopped.sort(), ['front-1', 'front-2', 'rear-1']);
  assert.ok(!sessions.ownsInSession('s1', 'rear-1'));
});

test('signing out one session leaves another session\'s screens playing', async () => {
  const stopped = [];
  const sessions = createPlaybackSessions({ stop: async active => stopped.push(active.sessionId) });
  for (const [session, screen, id] of [['s1', FRONT, 'a'], ['s10', FRONT, 'b']]) {
    await sessions.run(owner(session, screen), async state => { state.active = { sessionId: id }; });
  }
  await sessions.stopSession('s1');
  assert.deepEqual(stopped, ['a']);
});

test('the watch-time meter counts each screen as a stream against the account limit', async () => {
  let time = 0;
  const meter = createWatchTimeMeter({
    now: () => time, recordUsage: async () => {}, getQuotaStatus: async () => ({ remainingSeconds: 1000 }),
    getStreamLimit: async () => 2,
  });
  const begin = (screen, playbackId) => meter.begin({ viewer: owner('s1', screen), accountKey: 'acct', playbackId });
  assert.equal((await begin(FRONT, 'p1'))?.replaced, false);
  assert.equal((await begin(REAR, 'p2'))?.replaced, false);
  // Both are live: a heartbeat from either is current, not stale.
  assert.equal((await meter.heartbeat(owner('s1', FRONT), 'p1', 'playing')).stale, undefined);
  assert.equal((await meter.heartbeat(owner('s1', REAR), 'p2', 'playing')).stale, undefined);
  // A third screen is over the account's limit of two.
  await assert.rejects(begin('third-screen-003', 'p3'), { code: 'ACCOUNT_STREAM_LIMIT' });
  // Starting again on the front replaces only the front's playback.
  assert.equal((await begin(FRONT, 'p4')).replaced, true);
  assert.equal((await meter.heartbeat(owner('s1', FRONT), 'p1', 'playing')).stale, true);
  assert.equal((await meter.heartbeat(owner('s1', REAR), 'p2', 'playing')).stale, undefined);
  await meter.stopSession('s1');
  assert.equal((await meter.heartbeat(owner('s1', REAR), 'p2', 'playing')).stale, true);
});

test('the page script tags same-origin requests with its screen and leaves other hosts alone', async () => {
  const calls = [], beacons = [], store = new Map();
  const savedGlobals = {};
  const set = (name, value) => { savedGlobals[name] = Object.getOwnPropertyDescriptor(globalThis, name); Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }); };
  set('window', globalThis);
  set('location', { origin: 'https://player.test' });
  set('sessionStorage', { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) });
  set('fetch', async (input, init) => { calls.push({ input, init }); return {}; });
  set('navigator', { sendBeacon: (url, data) => { beacons.push({ url, data }); return true; } });
  try {
    await import(`../public/screen-id.js?load=${Date.now()}`);
    await window.fetch('/api/start?key=1');
    await window.fetch('https://elsewhere.test/api', { headers: { Accept: 'x' } });
    navigator.sendBeacon('/api/playback/usage', 'body');
    navigator.sendBeacon('https://elsewhere.test/b', 'body');
    const id = store.get('player-screen');
    assert.match(id, /^[a-zA-Z0-9-]{8,64}$/);
    assert.equal(calls[0].init.headers.get('X-Player-Screen'), id);
    assert.equal(calls[1].init?.headers?.get?.('X-Player-Screen') ?? null, null);
    assert.equal(beacons[0].url, `/api/playback/usage?screen=${id}`);
    assert.equal(beacons[1].url, 'https://elsewhere.test/b');
  } finally {
    for (const [name, descriptor] of Object.entries(savedGlobals)) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor); else delete globalThis[name];
    }
  }
});

test('a screen that is busy starting is reported when its session is stopped, and the others still stop', async () => {
  const stopped = [];
  const sessions = createPlaybackSessions({ stop: async active => stopped.push(active.sessionId) });
  await sessions.run(owner('s1', REAR), async state => { state.active = { sessionId: 'rear-1' }; });
  let release;
  const holding = sessions.run(owner('s1', FRONT), () => new Promise(resolve => { release = resolve; }));
  await assert.rejects(sessions.stopSession('s1'), /already in progress/);
  assert.deepEqual(stopped, ['rear-1']);
  release();
  await holding;
});

test('a stop for one playback does not end the stream that replaced it on the same screen', async () => {
  const stopped = [];
  const sessions = createPlaybackSessions({ stop: async active => stopped.push(active.sessionId) });
  const start = (id, playbackId) => sessions.run(owner('s1', FRONT), async state => {
    await sessions.stopState(state);
    state.active = { sessionId: id };
    state.playbackId = playbackId;
  });
  await start('stream-1', 'page-1');
  await start('stream-2', 'page-2');
  assert.deepEqual(stopped, ['stream-1']);
  // The first page's last report arrives late.
  await sessions.stopPlayback(owner('s1', FRONT), 'page-1');
  assert.deepEqual(stopped, ['stream-1'], 'the new stream is left alone');
  assert.ok(sessions.owns(owner('s1', FRONT), 'stream-2'));
  await sessions.stopPlayback(owner('s1', FRONT), 'page-2');
  assert.deepEqual(stopped, ['stream-1', 'stream-2'], 'its own page can end it');
  await sessions.stopPlayback(owner('s1', FRONT), 'page-2');
  assert.deepEqual(stopped, ['stream-1', 'stream-2'], 'and a repeat does nothing');
});
