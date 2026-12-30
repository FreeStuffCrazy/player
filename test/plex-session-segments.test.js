import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchPlexSegment } from '../plex-session.js';

const realFetch = globalThis.fetch;
const reply = (status) => new Response(status === 200 ? 'x' : null, { status });
const options = (probe, extra = {}) => ({ headers: {}, probe, session: 's', budgetMs: 800, confirmExpiredMs: 150, retryDelaysMs: [0, 20], ...extra });

test('a segment that arrives after a few 404s is returned', async (t) => {
  let calls = 0;
  globalThis.fetch = async () => reply(++calls < 4 ? 404 : 200);
  t.after(() => { globalThis.fetch = realFetch; });
  const result = await fetchPlexSegment('http://plex/x.ts', options(async () => 'alive'));
  assert.equal(result.response.status, 200);
  assert.equal(result.expired, false);
  assert.equal(calls, 4);
});

test('a session missing for a moment (a transcoder restarting after a seek) is not called expired', async (t) => {
  let calls = 0;
  const started = Date.now();
  globalThis.fetch = async () => reply(calls++ < 5 ? 404 : 200);
  t.after(() => { globalThis.fetch = realFetch; });
  // Missing from Plex's list for the first 60 ms, then back.
  const probe = async () => (Date.now() - started < 60 ? 'expired' : 'alive');
  const result = await fetchPlexSegment('http://plex/x.ts', options(probe));
  assert.equal(result.expired, false);
  assert.equal(result.response.status, 200);
});

test('a session that stays missing is expired', async (t) => {
  globalThis.fetch = async () => reply(404);
  t.after(() => { globalThis.fetch = realFetch; });
  const result = await fetchPlexSegment('http://plex/x.ts', options(async () => 'expired'));
  assert.equal(result.expired, true);
  assert.equal(result.response, null);
});

test('a segment that never appears while the session lives ends as a 404 when the budget is spent', async (t) => {
  globalThis.fetch = async () => reply(404);
  t.after(() => { globalThis.fetch = realFetch; });
  const result = await fetchPlexSegment('http://plex/x.ts', options(async () => 'alive', { budgetMs: 200 }));
  assert.equal(result.expired, false);
  assert.equal(result.response.status, 404);
});

test('a segment may take longer to arrive than Plex had to answer, as long as it keeps coming', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  globalThis.fetch = async (_url, { signal }) => new Response(new ReadableStream({
    async pull(controller) {
      this.sent = (this.sent ?? 0) + 1;
      await wait(60);
      if (signal.aborted) return controller.error(signal.reason);
      if (this.sent > 6) controller.close(); else controller.enqueue(new Uint8Array(10));
    },
  }), { headers: { 'Content-Type': 'video/mp2t' } });
  const { response } = await fetchPlexSegment('http://plex/x.ts', options(async () => 'alive', { budgetMs: 100, stallMs: 1000 }));
  assert.equal(response.headers.get('content-type'), 'video/mp2t');
  assert.equal((await response.arrayBuffer()).byteLength, 60);
});

test('a segment that stops coming is given up, and Plex is let go', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  let cancelled = false;
  globalThis.fetch = async () => new Response(new ReadableStream({ start: c => c.enqueue(new Uint8Array(1)), pull: () => new Promise(() => {}), cancel: () => { cancelled = true; } }));
  const { response } = await fetchPlexSegment('http://plex/x.ts', options(async () => 'alive', { stallMs: 50 }));
  await assert.rejects(response.arrayBuffer(), { name: 'TimeoutError' });
  assert.equal(cancelled, true);
});

test('Plex not answering at all is still "slow"', async (t) => {
  t.after(() => { globalThis.fetch = realFetch; });
  globalThis.fetch = (_url, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  assert.equal((await fetchPlexSegment('http://plex/x.ts', options(async () => 'alive', { budgetMs: 50 }))).slow, true);
});
