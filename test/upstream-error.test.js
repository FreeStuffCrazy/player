import test from 'node:test';
import assert from 'node:assert/strict';
import { describeUpstreamError, sendUpstreamFailure } from '../upstream-error.js';

const named = (name, more = {}) => Object.assign(new Error('x'), { name, ...more });

test('each kind of failure has its own words and code', () => {
  assert.deepEqual(describeUpstreamError(named('TimeoutError'), 'jellyfin'), { code: 'MEDIA_SERVER_UNREACHABLE', reason: 'timeout', error: 'Jellyfin took too long to answer' });
  assert.equal(describeUpstreamError(named('TimeoutError'), 'plex', { staysOnPage: true }).code, 'MEDIA_SERVER_TIMEOUT');
  assert.equal(describeUpstreamError(new TypeError('fetch failed'), 'plex', { staysOnPage: true }).code, 'MEDIA_SERVER_UNREACHABLE', 'a server that is down still leads to signing in');
  assert.deepEqual(describeUpstreamError(new TypeError('fetch failed'), 'plex'), { code: 'MEDIA_SERVER_UNREACHABLE', reason: 'connection', error: 'Plex could not be reached' });
  assert.equal(describeUpstreamError(named('Error', { code: 'RESPONSE_TOO_LARGE' }), 'emby').error, 'Emby sent more data at once than the player accepts');
  assert.deepEqual(describeUpstreamError(named('Error', { status: 503 }), 'emby'), { code: 'MEDIA_SERVER_ERROR', upstreamStatus: 503, error: 'Emby answered with an error (HTTP 503)' });
  assert.match(describeUpstreamError(named('Error', { status: 401 }), 'jellyfin').error, /no longer accepts this sign-in/);
  assert.equal(describeUpstreamError(new SyntaxError('Unexpected token <'), 'jellyfin').code, 'BAD_RESPONSE');
});

test('an unknown failure never repeats its own message, on the page or in the log', () => {
  const lines = [];
  const original = console.error;
  console.error = line => lines.push(line);
  let body;
  const res = { status() { return this; }, json(value) { body = value; } };
  try {
    sendUpstreamFailure({ method: 'GET', baseUrl: '/api/library', path: '/search', query: { q: 'private words', start: 'x' } }, res, new Error('https://media.example?api_key=secret'), { type: 'mystery' });
  } finally { console.error = original; }
  assert.equal(body.code, 'REQUEST_FAILED');
  assert.equal(body.error, 'Request failed; please try again');
  assert.match(lines[0], new RegExp(`ref=${body.ref} GET /api/library/search`));
  assert.doesNotMatch(JSON.stringify(body) + lines[0], /secret|media\.example|private/);
});
