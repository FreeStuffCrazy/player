import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../public/canvas2.html', import.meta.url), 'utf8');
const cut = (from, to) => page.slice(page.indexOf(from), page.indexOf(to, page.indexOf(from)));

// The player page's own live loading and reconnecting, with what surrounds them stubbed.
function livePage(answer, player = {}) {
  const banners = [], timers = [];
  const make = new Function('fetch', 'showBanner', 'setTimeout', 'clearTimeout', 'player', `
    const liveUrl = '/live', log = () => {}, hideStillImage = () => {}, showStillImage = () => {}, handleQuotaExceeded = () => {}, handleStreamLimit = () => {};
    let quotaExceededHandled = false, streamLimitHandled = false, playbackRegistered = false, showingStillImage = false, everPlayedLive = false, lastLiveError = null;
    ${cut('let liveLoad = null;', 'if (await rejectBlockedPlayback()) return;')}
    return { load: () => loadLiveAny().catch(scheduleLiveReconnect), lost: () => scheduleLiveReconnect() };`);
  return { banners, timers, ...make(async (_url, options) => answer(options), text => banners.push(text), work => timers.push(work), id => { if (id) timers[id - 1] = null; },
    { loadLiveMpegTs: async () => {}, play: async () => {}, stopLive() {}, ...player }) };
}

test('a channel that could not be tuned says why and is not tried again by itself', async () => {
  const live = livePage(() => Response.json({ error: 'The tuner is in use by another screen.', code: 'TUNER_UNAVAILABLE' }, { status: 503 }));
  await live.load();
  assert.match(live.banners.at(-1), /in use by another screen/);
  assert.equal(live.timers.length, 0);
});

test('any other failure of a live channel is reconnected', async () => {
  const live = livePage(() => Response.json({ error: 'Request failed' }, { status: 502 }));
  await live.load();
  assert.match(live.banners.at(-1), /reconnecting/);
  assert.equal(live.timers.length, 1);
});

test('the guide draws nothing until its channels have loaded, and then filters them afresh', () => {
  const view = readFileSync(new URL('../public/live-tv-view.js', import.meta.url), 'utf8');
  assert.match(view, /function render\(force = true\) \{\s*if \(!initialized\) return;/);
  assert.match(view, /channels=all\.channels \|\| \[\];filterKey=null;/);
});

test('Go live takes the place of a reconnect that is waiting, which would end the stream it started', async () => {
  const live = livePage(() => new Response('video', { headers: { 'content-type': 'video/mp4' } }));
  live.lost();
  assert.equal(live.timers.filter(Boolean).length, 1);
  await live.load();
  assert.equal(live.timers.filter(Boolean).length, 0);
});

test('a load that another took over from is not reconnected, and the player is told before the old stream is aborted', async () => {
  const order = [];
  let first = true;
  const live = livePage(({ signal }) => {
    if (!first) return new Response('video', { headers: { 'content-type': 'video/mp4' } });
    first = false;
    return new Promise((_, reject) => signal.addEventListener('abort', () => { order.push('aborted'); reject(signal.reason); }));
  }, { stopLive: () => order.push('stopLive') });
  const overtaken = live.load();
  await live.load();
  await overtaken;
  assert.deepEqual(order, ['stopLive', 'stopLive', 'aborted']);
  assert.equal(live.timers.length, 0);
});

test('a live stream the page ends itself is not reported as a failure', async () => {
  const source = readFileSync(new URL('../public/engine/player.js', import.meta.url), 'utf8');
  const take = name => { const at = source.search(new RegExp(`\\n  (?:async )?${name}\\(`)); return source.slice(at, source.indexOf('\n  }\n', at) + 5); };
  const Player = new Function('wait', `return class { ${take('stopLive')} ${take('produceVideo')} ${take('fail')} atStreamEnd() { return false; } }`)(async () => {});
  const states = [];
  const player = Object.assign(new Player(), { generation: 1, isLive: true, wantsPlayback: true, videoQueue: [], videoQueueCapacity: 5, clock: { stop() {} }, liveAbort: new AbortController(), setState: state => states.push(state) });
  const { signal } = player.liveAbort;
  const reading = player.produceVideo(1, { next: () => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))) });
  player.stopLive();
  await reading;
  assert.deepEqual(states, ['loading']);
});
