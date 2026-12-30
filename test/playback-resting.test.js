import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../public/canvas2.html', import.meta.url), 'utf8');
function cut(from, to) {
  const start = html.indexOf(from);
  const end = html.indexOf(to, start);
  assert.ok(start > 0 && end > start, from);
  return html.slice(start, end);
}

// The page's own code for a stream that is gone, its reports to the server, and its answer to a player error.
function page({ state = 'paused', recovered = false } = {}) {
  const calls = { reloads: [], reports: [], beacons: [], banners: [], played: 0, seeks: [] };
  const context = {
    player: { state, duration: 180, clock: { currentTime: 5 }, play: () => { calls.played += 1; }, seek: (at) => { calls.seeks.push(at); } },
    playbackId: 'one', currentQuality: 'high', leaving: false, directAttempt: false, nextEpisode: null, syncLocked: false,
    quotaExceededHandled: false, streamLimitHandled: false, heartbeatsPaused: false, playbackRegistered: true, usageEpoch: 0,
    reportPlaybackState: null, usageInFlight: false, queuedPlaybackState: null, quotaRemainingSeconds: null,
    recentlyRecovered: () => recovered, hideBanner() {}, renderPlayPause() {}, showBanner: (text) => calls.banners.push(text),
    reloadPlayback: async (...args) => { calls.reloads.push(args); },
    handleQuotaExceeded() {}, handleStreamLimit() {}, AbortSignal, Blob, Number, Math,
    navigator: { sendBeacon: (...args) => calls.beacons.push(args) },
    fetch: async (url, init) => { calls.reports.push(JSON.parse(init.body)); return { status: 409, json: async () => ({ code: 'PLAYBACK_EXPIRED' }) }; },
  };
  vm.runInNewContext(`${cut('      let restingId = null;', '      // A music stream that failed')}
    ${cut('      function recoverFromError(', '      const READ_AHEAD_SECONDS')}
    ${cut('      reportPlaybackState = (state, {beacon=false', '      setInterval(()=>{')}
    wakeOnUse(player); globalThis.fail = recoverFromError; globalThis.seek = seekThenReport;`, context);
  const plain = () => JSON.parse(JSON.stringify(calls.reloads));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  return { context, calls, plain, settle };
}

test('a stream that expires while paused is left alone, however often the page reports', async () => {
  const { context, calls, settle } = page();
  for (let i = 0; i < 5; i += 1) { context.reportPlaybackState('paused'); await settle(); }
  assert.equal(calls.reports.length, 1, 'nothing more is reported for a stream that is gone');
  assert.equal(calls.reloads.length, 0, 'and no other is started');
  assert.deepEqual(calls.banners, []);
  context.reportPlaybackState('stopped', { beacon: true, leave: true });
  assert.equal(calls.beacons.length, 1, 'leaving the page is still told');
});

test('play gets a resting page one new stream, playing; after that play is just play', async () => {
  const { context, calls, plain, settle } = page();
  context.reportPlaybackState('paused');
  await settle();
  await context.player.play();
  assert.deepEqual(plain(), [['high', { recovery: true, wanted: true }]]);
  assert.equal(calls.played, 0, 'the dead stream is not played');
  await context.player.play();
  assert.equal(calls.reloads.length, 1);
  assert.equal(calls.played, 1);
});

test('a seek gets a resting page a stream at that place, still paused', async () => {
  const { context, calls, plain, settle } = page();
  context.reportPlaybackState('paused');
  await settle();
  await context.player.seek(42);
  assert.deepEqual(plain(), [['high', { recovery: true, wanted: false, at: 42 }]]);
  assert.deepEqual(calls.seeks, []);
});

test('a seek is reported as playing or paused, and not at all when it wakes a resting page', async () => {
  const { context, settle } = page();
  const reported = [];
  context.isLive = false;
  context.reportProgress = (state) => reported.push(state);
  for (const state of ['playing', 'buffering', 'paused', 'error', 'ended']) {
    context.player.state = state;
    await context.seek(10);
  }
  assert.deepEqual(reported, ['playing', 'playing', 'paused']);
  context.player.state = 'paused';
  context.reportPlaybackState('paused');
  await settle();
  await context.seek(42);
  assert.equal(reported.length, 3);
});

test('another stream, such as the next track, does not rest', async () => {
  const { context, calls, settle } = page();
  context.reportPlaybackState('paused');
  await settle();
  context.playbackId = 'two';
  await context.player.play();
  assert.equal(calls.played, 1);
  assert.equal(calls.reloads.length, 0);
});

test('a stream that expires while it plays is started again at once, as before', async () => {
  const { context, calls, plain, settle } = page({ state: 'playing' });
  context.reportPlaybackState('playing');
  await settle();
  assert.deepEqual(plain(), [['high', { recovery: true }]]);
  assert.deepEqual(calls.banners, []);
  const again = page({ state: 'playing', recovered: true });
  again.context.reportPlaybackState('playing');
  await again.settle();
  assert.equal(again.calls.reloads.length, 0);
  assert.equal(again.calls.banners.length, 1);
});

test('a stream that fails while paused rests; one that fails while playing is recovered', async () => {
  const { context, calls } = page({ state: 'error' });
  context.fail({ paused: true });
  assert.equal(calls.reloads.length, 0);
  await context.player.play();
  assert.equal(calls.reloads.length, 1);
  const playing = page({ state: 'error' });
  playing.context.fail();
  assert.equal(playing.calls.reloads.length, 1);
});
