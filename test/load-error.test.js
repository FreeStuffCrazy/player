import test from 'node:test';
import assert from 'node:assert/strict';
import { responseError, errorDetails, fetchJson } from '../public/load-error.js';

test('a failure is explained, with details that make a screenshot useful', () => {
  const err = responseError('/api/library/library/abc?sort=titleSort&start=2000&size=1000', 502, { error: 'Jellyfin answered with an error (HTTP 500)', code: 'MEDIA_SERVER_ERROR', ref: '3fa9c1', upstreamStatus: 500, ms: 1234 });
  assert.equal(err.message, 'Jellyfin answered with an error (HTTP 500)');
  assert.equal(errorDetails(err, new Date('2026-12-23T21:10:30Z')),
    'Ref 3fa9c1 · MEDIA_SERVER_ERROR · HTTP 502 (media server 500) · /api/library/library/abc from item 2000 · 1.2 s · 2026-12-23 21:10 UTC');
});

test('an answer with no explanation still gives the status, and a search is never shown', () => {
  const err = responseError('/api/library/search?q=private', 504, null);
  assert.equal(err.message, 'The player answered with an error (HTTP 504)');
  assert.equal(err.code, null);
  assert.doesNotMatch(errorDetails(err), /private/);
});

test('leaving the page is not a failure; the player being down is', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => { throw new DOMException('gone', 'AbortError'); };
    await assert.rejects(fetchJson('/api/x'), { name: 'AbortError' });
    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await assert.rejects(fetchJson('/api/x'), { code: 'PLAYER_UNREACHABLE' });
  } finally { globalThis.fetch = original; }
});
