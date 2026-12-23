import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('../public/canvas2.html', import.meta.url), 'utf8');
const cut = (from, to) => page.slice(page.indexOf(from), page.indexOf(to, page.indexOf(from)));

// The player page's own live loading and reconnecting, with what surrounds them stubbed.
function livePage(answer) {
  const banners = [], timers = [];
  const make = new Function('fetch', 'showBanner', 'setTimeout', `
    const player = { loadLiveMpegTs: async () => {}, play: async () => {} };
    const liveUrl = '/live', log = () => {}, hideStillImage = () => {}, showStillImage = () => {}, handleQuotaExceeded = () => {}, handleStreamLimit = () => {};
    let quotaExceededHandled = false, streamLimitHandled = false, playbackRegistered = false, showingStillImage = false, everPlayedLive = false, lastLiveError = null;
    ${cut('async function loadLiveAny()', 'if (await rejectBlockedPlayback()) return;')}
    return { load: () => loadLiveAny().catch(scheduleLiveReconnect) };`);
  return { banners, timers, ...make(async () => answer(), text => banners.push(text), work => timers.push(work)) };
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
