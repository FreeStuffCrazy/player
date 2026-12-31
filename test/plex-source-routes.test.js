import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { createCookieSealer } from '../session-cookie.js';

// Drive the real server through the Plex source end to end: sign-in,
// browsing, playback, the media proxy, watch state and the account key
// handed to limit plugins. Plex and plex.tv are mocked; nothing leaves the process.
const temporary = mkdtempSync(path.join(tmpdir(), 'tesladash-source-test-'));
const SECRET = 'test-only-secret-with-at-least-32-characters';
const pluginPath = path.join(temporary, 'limits-plugin.js');
writeFileSync(pluginPath, `
export default {
  getQuotaStatus(key) {
    globalThis.__limitKeys.push(['quota', key]);
    return { remainingSeconds: 3600, resetAt: '2026-11-16T00:00:00.000Z', internalLedger: 'kept on the server',
      breakdown: [{ label: 'Allowance', seconds: 3000 }, { label: '', seconds: 5 }, { label: 'No seconds' }] };
  },
  getAccountKey(session, key) {
    globalThis.__limitKeys.push(['account', session.sourceType, session.accountId, key, typeof session.accountToken]);
    return key;
  },
  registerRoutes(_app, context) { globalThis.__accounts = context.accounts; },
};
`);
globalThis.__limitKeys = [];
Object.assign(process.env, {
  DATA_DIR: temporary, NODE_ENV: 'development', SESSION_SECRET: SECRET,
  PLEX_URL: 'https://plex.example', PLEX_CLIENT_ID: 'test-client', PLEX_EMAIL: 'owner@example.test',
  APP_ORIGIN: 'https://dash.example', TRUST_PROXY: '', FREESTUFFCRAZY_PLUGINS_DIR: '', EMBY_URL: '', JELLYFIN_URL: '', FREESTUFFCRAZY_ADMIN: '',
  FREESTUFFCRAZY_PLUGIN_MODULES: pathToFileURL(pluginPath).href,
  // With the admin area configured, sign-ins are recorded for account search.
  FREESTUFFCRAZY_ADMIN_TOKEN_SHA256: 'a'.repeat(64),
});

const originalFetch = globalThis.fetch;
const calls = [];
let pinSequence = 500;
// Requests for a stream's playlist that time out first, as when Plex waits on a drive spinning up.
let coldDriveTimeouts = 0;
let oversizedPlaylist = null;
const oversizedBody = () => new Response('x'.repeat(4 * 1024 * 1024 + 1), {
  headers: { 'Content-Type': 'application/vnd.apple.mpegurl', ...(oversizedPlaylist === 'declared' ? { 'Content-Length': String(4 * 1024 * 1024 + 1) } : {}) },
});
// A test's own answers: path -> Response, or a function of the URL. Anything else is answered below.
const answers = new Map();
globalThis.fetch = async (value, options = {}) => {
  const url = new URL(value);
  calls.push({ url, options });
  const own = answers.get(url.pathname);
  if (own) return own(url);
  const json = body => Response.json(body);
  const p = url.pathname;
  const m = options.method || 'GET';
  if (p === '/identity') return json({ MediaContainer: { machineIdentifier: 'test-server' } });
  if (p === '/:/prefs') return json({ MediaContainer: { Setting: [] } });
  if (p === '/api/v2/pins') return json({ id: ++pinSequence, code: 'TEST' });
  if (/^\/api\/v2\/pins\/\d+$/.test(p)) return json({ authToken: 'test-account-token' });
  if (p === '/api/v2/home/users') return json({ users: [{ id: 10, title: 'Owner', admin: true }] });
  if (p === '/api/v2/user') return json({ id: 1, username: 'Owner', email: 'Owner@Example.test', confirmed: true });
  if (p === '/api/v2/resources') return json([{ clientIdentifier: 'test-server', provides: 'server', owned: true, accessToken: 'test-server-token' }]);
  if (p === '/accounts') return json({ MediaContainer: { Account: [{ id: 1, name: 'Owner' }] } });
  if (p === '/library/sections') return json({ MediaContainer: { Directory: [{ key: '1', title: 'Movies', type: 'movie', agent: 'tv.plex.agents.movie' }, { key: '4', title: 'Clips', type: 'movie', agent: 'tv.plex.agents.none' }, { key: '5', title: 'Old clips', type: 'movie', agent: 'com.plexapp.agents.none' }] } });
  if (p === '/library/metadata/5') return json({ MediaContainer: { Metadata: [{ ratingKey: '5', type: 'movie', title: 'Test Movie', year: 2020, duration: 100000, thumb: '/library/metadata/5/thumb/1' }] } });
  if (p === '/library/metadata/7') return json({ MediaContainer: { Metadata: [{ ratingKey: '7', type: 'track', title: 'A Song', index: 2, parentIndex: 1, parentKey: '/library/metadata/200', grandparentKey: '/library/metadata/100', parentTitle: 'An Album', grandparentTitle: 'An Artist', duration: 200000, thumb: '/library/metadata/7/thumb/1', Media: [{ Part: [{ Stream: [{ id: 70, streamType: 4, provider: 'com.plexapp.agents.lyricfind', timed: 1 }] }] }] }] } });
  if (p === '/library/streams/70') return new Response('<Lyrics><Line startOffset="2000"><Span>La la</Span></Line></Lyrics>');
  if (p === '/playlists') return json({ MediaContainer: { Metadata: [{ ratingKey: '900', type: 'playlist', title: 'Fun', composite: '/playlists/900/composite/1', leafCount: 1 }] } });
  if (p === '/playlists/900/items') return json({ MediaContainer: { Metadata: [{ ratingKey: '7', type: 'track', title: 'A Song', index: 2 }] } });
  if (p === '/library/metadata/7/nearest') return json({ MediaContainer: { Metadata: [{ ratingKey: '8', type: 'track', title: 'Close One', index: 1 }] } });
  if (p === '/library/metadata/100/popularLeaves') return json({ MediaContainer: { Metadata: [{ ratingKey: '7', type: 'track', title: 'A Song', index: 2 }] } });
  if (p === '/library/metadata/100/similar') return json({ MediaContainer: { Metadata: [{ ratingKey: '101', type: 'artist', title: 'Frida' }] } });
  if (p === '/library/metadata/100/related') return json({ MediaContainer: { Hub: [] } });
  if (p === '/library/metadata/200/children') return json({ MediaContainer: { Metadata: [6, 7, 8].map(n => ({ ratingKey: String(n), type: 'track', title: `Song ${n}`, index: n - 5, parentIndex: 1, duration: 200000 })) } });
  if (p === '/music/:/transcode/universal/decision') return json({ MediaContainer: {} });
  if (p === '/music/:/transcode/universal/start.m3u8') {
    const session = url.searchParams.get('session');
    return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=128000\nsession/${session}/base/index.m3u8\n`, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
  }
  if (/^\/music\/:\/transcode\/universal\/session\/[^/]+\/base\/index\.m3u8$/.test(p)) {
    return new Response('#EXTM3U\n#EXTINF:10.0,\n00000.ts\n#EXT-X-ENDLIST\n', { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
  }
  if (/^\/music\/:\/transcode\/universal\/session\/[^/]+\/base\/00000\.ts$/.test(p)) return new Response(new Uint8Array(188), { headers: { 'Content-Type': 'audio/mp2t' } });
  if (p === '/music/:/transcode/universal/stop') return new Response('');
  if (p === '/video/:/transcode/universal/decision') return json({ MediaContainer: {} });
  if (p === '/video/:/transcode/universal/start.m3u8') {
    if (oversizedPlaylist) return oversizedBody();
    const session = url.searchParams.get('session');
    return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nsession/${session}/base/index.m3u8\n`, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
  }
  if (/^\/video\/:\/transcode\/universal\/session\/[^/]+\/base\/index\.m3u8$/.test(p)) {
    if (oversizedPlaylist) return oversizedBody();
    if (coldDriveTimeouts > 0) { coldDriveTimeouts -= 1; throw new DOMException('The operation timed out.', 'TimeoutError'); }
    return new Response('#EXTM3U\n#EXTINF:8.0,\n00000.ts\n#EXT-X-ENDLIST\n', { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
  }
  if (/^\/video\/:\/transcode\/universal\/session\/[^/]+\/base\/00000\.ts$/.test(p)) {
    return new Response(new Uint8Array(188), { headers: { 'Content-Type': 'video/mp2t' } });
  }
  if (p === '/livetv/dvrs/25/channels/abc-espn/tune' && m === 'POST') return json({ MediaContainer: { MediaSubscription: [{ MediaGrabOperation: [{ id: 'op-1234-abcd', Metadata: { key: '/livetv/sessions/11111111-2222-3333-4444-555555555555', ratingKey: '777', duration: 3600000 } }] }] } });
  if (p === '/livetv/dvrs/25/channels/abc-nbc/tune' && m === 'POST') return json({ MediaContainer: { size: 0, message: 'Could not tune channel. Please check your tuner or antenna.', status: -1 } });
  if (/^\/livetv\/sessions\/s-1\/op-1234-abcd\/seg[56]\.ts$/.test(p)) return new Response(new Uint8Array(188), { headers: { 'Content-Type': 'video/mp2t' } });
  if (p === '/livetv/dvrs') return json({ MediaContainer: { Dvr: [{ key: '25', epgIdentifier: 'tv.plex.providers.epg.cloud:25', lineupTitle: 'Lineup', Lineup: [{ id: 'lineup://tv.plex.providers.epg.cloud/abc#Lineup' }] }] } });
  if (p === '/livetv/dvrs/25') return json({ MediaContainer: { Dvr: [{ key: '25', Device: [{ ChannelMapping: [
    { channelKey: 'abc-espn', deviceIdentifier: '38', enabled: '1', lineupIdentifier: '038' },
    { channelKey: 'abc-nbc', deviceIdentifier: '3', enabled: '1', lineupIdentifier: '003' },
    { channelKey: 'abc-off', deviceIdentifier: '9', enabled: '0', lineupIdentifier: '009' },
    { channelKey: 'abc-unknown', deviceIdentifier: '11', enabled: '1', lineupIdentifier: '011' }] }] }] } });
  if (p === '/livetv/epg/channels') return json({ MediaContainer: { Channel: [
    { identifier: '038', key: 'abc-espn', channelVcn: '038', title: 'ESPN', callSign: 'ESPN' },
    { identifier: '003', key: 'abc-nbc', channelVcn: '003', title: 'NBC', callSign: 'KNTV' },
    { identifier: '009', key: 'abc-off', channelVcn: '009', title: 'Off', callSign: 'OFF' }] } });
  if (p === '/tv.plex.providers.epg.cloud:25/grid') return json({ MediaContainer: { Metadata: [
    { type: 'episode', title: 'Pilot', grandparentTitle: 'The Show', summary: 'It begins', Media: [{ channelIdentifier: 'abc-nbc', beginsAt: 1000, endsAt: 4600 }, { channelIdentifier: 'abc-espn', beginsAt: 5000, endsAt: 6000 }, { channelIdentifier: 'abc-nbc', beginsAt: 99000, endsAt: 99900 }] },
    { type: 'movie', title: 'A Film', summary: '', Media: [{ channelIdentifier: 'abc-espn', beginsAt: 2000, endsAt: 5000 }] }] } });
  if (p === '/:/timeline') return new Response('');
  if (p === '/video/:/transcode/universal/stop') return new Response('');
  if (/^\/(video|music)\/:\/transcode\/universal\/ping$/.test(p)) return new Response('');
  if (p === '/:/progress' || p === '/:/scrobble' || p === '/:/unscrobble') return new Response('');
  if (p === '/photo/:/transcode') return new Response(new Uint8Array(10), { headers: { 'Content-Type': 'image/jpeg' } });
  throw new Error(`Unexpected mocked upstream request: ${p}`);
};
const { app } = await import('../server.js');
after(() => { globalThis.fetch = originalFetch; rmSync(temporary, { recursive: true, force: true }); });

function request(url, { method = 'GET', body, cookie = '', headers: extraHeaders = {}, ip } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    socket.encrypted = true;
    if (ip) Object.defineProperty(socket, 'remoteAddress', { value: ip });
    const req = new IncomingMessage(socket);
    req.url = url; req.method = method;
    const payload = body === undefined ? null : JSON.stringify(body);
    req.headers = { host: 'dash.example', origin: 'https://dash.example', cookie, ...extraHeaders, ...(payload ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } : {}) };
    const res = new ServerResponse(req);
    const chunks = [];
    res.write = function (chunk) { if (chunk) chunks.push(Buffer.from(chunk)); return true; };
    res.end = function (chunk) {
      if (chunk && typeof chunk !== 'function') chunks.push(Buffer.from(chunk));
      const buffer = Buffer.concat(chunks);
      const type = String(res.getHeader('content-type') || '');
      const text = /json|text|mpegurl/.test(type) ? buffer.toString() : '';
      resolve({ status: res.statusCode, headers: res.getHeaders(), bytes: buffer.length, text,
        json: text.startsWith('{') || text.startsWith('[') ? JSON.parse(text) : null });
      res.emit('finish'); return res;
    };
    app.handle(req, res, reject);
    if (payload) req.push(payload);
    req.push(null);
  });
}
const cookieFrom = (response, name) => [response.headers['set-cookie'] || []].flat().find(value => value.startsWith(name + '='))?.split(';')[0];
const callsTo = pathname => calls.filter(call => call.url.pathname === pathname);

// Sign-in is rate limited by address, so each one comes from its own.
let signIns = 0;
async function signIn() {
  const start = await request('/api/auth/plex/pin', { method: 'POST', ip: `203.0.113.${++signIns}` });
  const poll = await request(`/api/auth/plex/poll?id=${start.json.id}`, { cookie: cookieFrom(start, 'freeStuffCrazyPlayerLogin') });
  assert.equal(poll.json.authenticated, true);
  return cookieFrom(poll, 'freeStuffCrazyPlayerSession');
}

test('the session cookie stores the Plex credential under its source, and pre-upgrade cookies still work', async () => {
  const cookie = await signIn();
  const payload = createCookieSealer(SECRET).open('session', decodeURIComponent(cookie.split('=')[1]));
  assert.equal(payload.v, 4);
  assert.equal(payload.active, 'plex');
  assert.equal(payload.creds.plex.type, 'plex');
  assert.equal(payload.creds.plex.userToken, 'test-server-token');
  assert.equal(payload.creds.plex.accountId, '1');
  assert.equal(payload.userToken, undefined, 'tokens live only inside the source credential');

  // A v3 cookie issued before this change opens as the Plex credential.
  const legacy = createCookieSealer(SECRET).seal('session', {
    v: 3, sid: 'legacy-session', accountId: 1, generation: 0, accountToken: 'test-account-token',
    userToken: 'test-server-token', title: 'Before upgrade', profileId: '10', plexUrl: 'https://plex.example',
    machineIdentifier: 'test-server', renewedAt: Date.now(),
  }, 60000);
  const me = await request('/api/auth/me', { cookie: `freeStuffCrazyPlayerSession=${legacy}` });
  assert.equal(me.status, 200);
  assert.equal(me.json.title, 'Before upgrade');
});

test('browsing, playback, the media proxy and watch state go through the Plex source', async () => {
  const cookie = await signIn();

  const libraries = await request('/api/library/libraries', { cookie });
  assert.deepEqual(libraries.json, [{ id: '1', title: 'Movies', type: 'movie' }, { id: '4', title: 'Clips', type: 'video' }, { id: '5', title: 'Old clips', type: 'video' }],
    'a library with no metadata agent (Other Videos) is a video library; a movie library is not');
  const alias = await request('/api/plex/libraries', { cookie });
  assert.deepEqual(alias.json, libraries.json, 'the original /api/plex path still works');
  assert.equal((await request('/api/library/item/not-a-key', { cookie })).status, 400);

  const item = await request('/api/library/item/5', { cookie });
  assert.equal(item.json.title, 'Test Movie');
  assert.match(item.json.thumbnail, /^\/api\/library\/thumb\?/);
  const thumb = await request(item.json.thumbnail, { cookie });
  assert.equal(thumb.status, 200);
  assert.equal(thumb.headers['content-type'], 'image/jpeg');
  assert.equal(thumb.headers['cache-control'], 'private, max-age=86400', 'a picture is kept by the browser, not fetched again at every scroll');
  assert.match(thumb.headers.vary, /\bCookie\b/, 'and only for the session that fetched it');

  const direct = await request('/api/playback/direct-capable', { cookie });
  assert.equal(typeof direct.json.capable, 'boolean');

  // Start a stream: the playlist comes back rewritten through /proxy/.
  const started = await request('/api/start?key=5&quality=low&playbackId=test-play', { cookie });
  assert.equal(started.status, 200, started.text);
  const variant = started.text.split('\n').find(line => line.startsWith('/proxy/'));
  assert.match(variant, /^\/proxy\/video\/:\/transcode\/universal\/session\/[\w-]+\/base\/index\.m3u8$/);
  const sessionId = /session\/([\w-]+)\//.exec(variant)[1];
  const decision = callsTo('/video/:/transcode/universal/decision').at(-1);
  assert.equal(decision.url.searchParams.get('path'), '/library/metadata/5');
  assert.equal(decision.options.headers['X-Plex-Token'], 'test-server-token', 'playback uses the profile token');

  // Plex not answering in time is a 503 the player asks again after, not a failed stream.
  coldDriveTimeouts = 1;
  const slow = await request(variant, { cookie });
  assert.equal(slow.status, 503);
  assert.equal(slow.headers['retry-after'], '1');
  assert.equal(slow.json.code, 'MEDIA_SERVER_SLOW');

  const media = await request(variant, { cookie });
  assert.equal(media.status, 200);
  const segment = media.text.split('\n').find(line => line.startsWith('/proxy/'));
  assert.match(segment, new RegExp(`session/${sessionId}/base/00000\\.ts$`));
  const bytes = await request(segment, { cookie });
  assert.equal(bytes.status, 200);
  assert.equal(bytes.headers['content-type'], 'video/mp2t');
  assert.equal(bytes.bytes, 188);

  // Another stream's segments are refused.
  assert.equal((await request('/proxy/video/:/transcode/universal/session/someone-else/base/00000.ts', { cookie })).status, 403);

  // Watch state.
  assert.equal((await request('/api/library/progress', { method: 'POST', cookie, body: { ratingKey: '5', timeMs: 30000, durationMs: 100000, state: 'paused' } })).status, 200);
  const progress = callsTo('/:/progress').at(-1);
  assert.equal(progress.url.searchParams.get('key'), '5');
  assert.equal(progress.url.searchParams.get('state'), 'paused');
  assert.equal((await request('/api/library/progress', { method: 'POST', cookie, body: { ratingKey: 'x', timeMs: 1 } })).status, 400);
  // Past the watched point the item counts as played once, however many reports follow (each one adds a play in Plex).
  const scrobblesBefore = callsTo('/:/scrobble').length;
  for (const state of ['playing', 'playing', 'paused', 'playing']) {
    assert.equal((await request('/api/library/progress', { method: 'POST', cookie, body: { ratingKey: '6', timeMs: 95000, durationMs: 100000, state } })).status, 200);
  }
  assert.equal(callsTo('/:/scrobble').length - scrobblesBefore, 1);
  // Going back (watching it again) starts a new viewing, which counts again at the end.
  await request('/api/library/progress', { method: 'POST', cookie, body: { ratingKey: '6', timeMs: 1000, durationMs: 100000, state: 'playing' } });
  await request('/api/library/progress', { method: 'POST', cookie, body: { ratingKey: '6', timeMs: 96000, durationMs: 100000, state: 'playing' } });
  assert.equal(callsTo('/:/scrobble').length - scrobblesBefore, 2);
  assert.equal((await request('/api/library/watched/5', { method: 'POST', cookie })).status, 200);
  assert.equal(callsTo('/:/scrobble').at(-1).url.searchParams.get('key'), '5');
  assert.equal((await request('/api/plex/unwatched/5', { method: 'POST', cookie })).status, 200);
  assert.equal(callsTo('/:/unscrobble').at(-1).url.searchParams.get('key'), '5');

  // Signing out stops the transcode the source started.
  assert.equal((await request('/api/auth/logout', { method: 'POST', cookie })).status, 200);
  assert.equal(callsTo('/video/:/transcode/universal/stop').at(-1).url.searchParams.get('session'), sessionId);
});

// Sign-in is rate limited, so the live TV tests share one session.
let liveCookie = null;
const liveSession = async () => (liveCookie ??= await signIn());

test('live TV: the DVR\'s mapped channels and its guide come from Plex', async () => {
  const cookie = await liveSession();
  assert.deepEqual((await request('/api/library/live/available', { cookie })).json, { enabled: true });
  const channels = (await request('/api/library/live/channels', { cookie })).json;
  assert.equal(channels.enabled, true);
  assert.deepEqual(channels.channels.map(channel => [channel.id, channel.number, channel.name]), [['25-003', '003', 'KNTV'], ['25-011', '011', ''], ['25-038', '038', 'ESPN']],
    'only channels that are on, in channel order; one the lineup does not name is shown by its number');
  const guide = (await request('/api/library/live/guide?ids=25-038,25-003&start=0&end=7000000', { cookie })).json.channels;
  assert.deepEqual(guide['25-003'].programs.map(program => [program.title, program.start, program.end]), [['The Show: Pilot', 1_000_000, 4_600_000]], 'an airing outside the window is left out');
  assert.deepEqual(guide['25-038'].programs.map(program => [program.title, program.description, program.start]), [['A Film', '', 2_000_000], ['The Show: Pilot', 'It begins', 5_000_000]], 'in order of start');
  const grid = calls.findLast(call => call.url.pathname === '/tv.plex.providers.epg.cloud:25/grid').url.searchParams;
  const asked = path => callsTo(path).length;
  const paths = ['/livetv/dvrs', '/livetv/epg/channels', '/tv.plex.providers.epg.cloud:25/grid'], before = paths.map(asked);
  assert.deepEqual((await request('/api/library/live/guide?ids=25-003&start=0&end=7000000', { cookie })).json.channels['25-003'], guide['25-003']);
  assert.deepEqual(paths.map(asked), before, 'what is known is kept from one request to the next');
  assert.equal(grid.get('type'), '1,2,4');
  assert.equal(grid.get('beginsAt<'), '7000');
  assert.equal(grid.get('endsAt>'), '0');
  assert.equal((await request('/api/library/live/guide?ids=nope&start=0&end=1000', { cookie })).status, 400);
});

test('live TV: one screen at a time uses the tuner, and a second is told so without tuning', async () => {
  const cookie = await liveSession();
  const asScreen = (screen, playbackId) => request(`/api/library/live/stream?channelId=25-038&playbackId=${playbackId}`, { cookie, headers: { 'x-player-screen': screen } });
  const first = await asScreen('screen-aaaaaaaa', 'plex-cap-a');
  assert.equal(first.status, 200);
  const tunes = callsTo('/livetv/dvrs/25/channels/abc-espn/tune').length;
  const second = await asScreen('screen-bbbbbbbb', 'plex-cap-b');
  assert.equal(second.status, 503);
  assert.equal(second.json.code, 'TUNER_UNAVAILABLE');
  assert.match(second.json.error, /in use by another screen/);
  assert.equal(callsTo('/livetv/dvrs/25/channels/abc-espn/tune').length, tunes, 'the second screen does not tune');
  // The first screen leaving frees it for the other.
  assert.equal((await request('/api/playback/usage', { method: 'POST', cookie, headers: { 'x-player-screen': 'screen-aaaaaaaa' }, body: { playbackId: 'plex-cap-a', state: 'stopped', leave: true } })).status, 200);
  const third = await asScreen('screen-bbbbbbbb', 'plex-cap-c');
  assert.equal(third.status, 200);
  await request('/api/playback/usage', { method: 'POST', cookie, headers: { 'x-player-screen': 'screen-bbbbbbbb' }, body: { playbackId: 'plex-cap-c', state: 'stopped', leave: true } });
});

test('live TV: a channel is tuned once, streamed as one MPEG-TS, kept alive, and leaving tells Plex the session stopped', async () => {
  const cookie = await liveSession();
  const tunedBefore = callsTo('/livetv/dvrs/25/channels/abc-espn/tune').length;
  const stream = await request('/api/library/live/stream?channelId=25-038&playbackId=plex-live', { cookie });
  assert.equal(stream.status, 200);
  assert.equal(stream.headers['content-type'], 'video/mp2t');
  assert.equal(stream.bytes, 188, "the transcoder's playlist is followed to its segments");
  const tunes = callsTo('/livetv/dvrs/25/channels/abc-espn/tune').slice(tunedBefore);
  assert.equal(tunes.length, 1, 'a channel is tuned once: a second tune can take a second tuner');
  assert.equal(tunes[0].options.method, 'POST', 'the channel is named by its key, not its number');
  const identifier = tunes[0].options.headers['X-Plex-Session-Identifier'];
  assert.ok(identifier, 'the viewer\'s own session identifier goes with the tune');
  const asked = callsTo('/video/:/transcode/universal/start.m3u8').at(-1).url.searchParams;
  assert.equal(asked.get('path'), '/livetv/sessions/11111111-2222-3333-4444-555555555555', 'the transcoder is asked for the session, as Plex clients do');
  assert.equal(asked.get('X-Plex-Session-Identifier'), identifier, 'and ties its request to the same session');
  // The video is converted to the tier's size, frame rate and bitrate (the default tier here is high: 720p, 30 frames a second);
  // a live channel has no stream details for the server to check, so it would pass the tuner's video on unchanged otherwise.
  assert.equal(asked.get('directStream'), '0');
  assert.equal(asked.get('videoResolution'), '1280x720');
  assert.match(asked.get('X-Plex-Client-Profile-Extra'), /video\.frameRate&value=30/);
  // The page leaving tells Plex the session stopped, which lets the tuner go.
  const stops = () => callsTo('/:/timeline').filter(call => call.url.searchParams.get('state') === 'stopped').length;
  const before = stops();
  assert.equal((await request('/api/playback/usage', { method: 'POST', cookie, body: { playbackId: 'plex-live', state: 'stopped', leave: true } })).status, 200);
  assert.equal(stops(), before + 1);
  const stopped = callsTo('/:/timeline').findLast(call => call.url.searchParams.get('state') === 'stopped').url.searchParams;
  assert.equal(stopped.get('key'), '/livetv/sessions/11111111-2222-3333-4444-555555555555');
  assert.equal(stopped.get('ratingKey'), '777');
  assert.equal(stopped.get('X-Plex-Session-Identifier'), identifier);
  assert.ok(callsTo('/video/:/transcode/universal/stop').length >= 1, 'and its transcode is stopped');
  // A channel the server cannot tune is a clear, retryable failure, not an empty stream.
  const refused = await request('/api/library/live/stream?channelId=25-003&playbackId=plex-live-2', { cookie });
  assert.equal(refused.status, 503);
  assert.equal(refused.json.code, 'TUNER_UNAVAILABLE');
  assert.match(refused.json.error, /could not be tuned/);
  assert.equal(refused.headers['retry-after'], '5');
  assert.equal(callsTo('/livetv/dvrs/25/channels/abc-nbc/tune').length, 1, 'and is not asked again');
  // A channel that just failed is not tuned again for a while: each tune puts a session on the server.
  const again = await request('/api/library/live/stream?channelId=25-003&playbackId=plex-live-2b', { cookie });
  assert.equal(again.status, 503);
  assert.match(again.json.error, /a moment ago/);
  assert.equal(callsTo('/livetv/dvrs/25/channels/abc-nbc/tune').length, 1, 'without asking the server');
  assert.equal((await request('/api/library/live/stream?channelId=99-999&playbackId=plex-live-3', { cookie })).status, 404);
});

test('a page that goes on reporting keeps its own Plex session alive, paused or playing', async () => {
  const cookie = await signIn();
  const pings = () => callsTo('/video/:/transcode/universal/ping');
  const report = async (playbackId, state) => {
    const answer = await request('/api/playback/usage', { method: 'POST', cookie, body: { playbackId, state } });
    await new Promise(resolve => setTimeout(resolve, 10));
    return answer.status;
  };
  const before = pings().length;
  assert.equal((await request('/api/start?key=5&playbackId=long-pause', { cookie })).status, 200);
  const session = callsTo('/video/:/transcode/universal/start.m3u8').at(-1).url.searchParams.get('session');
  assert.equal(await report('long-pause', 'paused'), 200);
  assert.equal(pings().length, before + 1);
  assert.equal(pings().at(-1).url.searchParams.get('session'), session);
  assert.ok(pings().at(-1).options.headers['X-Plex-Token'], 'Plex ignores a ping without the token');
  assert.equal(pings().at(-1).url.searchParams.has('X-Plex-Token'), false, 'which stays out of the address');
  await report('long-pause', 'paused');
  assert.equal(pings().length, before + 1, 'not at every report');
  await report('another-page', 'paused');
  await report('long-pause', 'stopped');
  assert.equal(pings().length, before + 1, 'not for a page that does not own the stream, nor one that has ended');
  const now = Date.now;
  try {
    Date.now = () => now() + 26000;
    assert.equal(await report('long-pause', 'paused'), 200);
    assert.equal(pings().length, before + 2, 'and again as time goes by');
  } finally { Date.now = now; }
});

test('Plex playlists are bounded at stream start and in the media proxy', async () => {
  const cookie = await signIn();
  try {
    oversizedPlaylist = 'declared';
    assert.equal((await request('/api/start?key=5&playbackId=oversized-start', { cookie })).status, 502);

    oversizedPlaylist = null;
    const started = await request('/api/start?key=5&playbackId=bounded-proxy', { cookie });
    assert.equal(started.status, 200);
    const variant = started.text.split('\n').find(line => line.startsWith('/proxy/'));

    oversizedPlaylist = 'streamed'; // No Content-Length: the body itself must be checked.
    assert.equal((await request(variant, { cookie })).status, 502);
  } finally {
    oversizedPlaylist = null;
  }
});

test('a browser that can take a track at its own sample rate is not made to take 48 kHz', async () => {
  const cookie = await signIn();
  const started = await request('/api/start?key=7&quality=low&playbackId=music-source-rate&rate=source', { cookie });
  assert.equal(started.status, 200, started.text);
  const decision = callsTo('/music/:/transcode/universal/decision').at(-1);
  const profile = decision.url.searchParams.get('X-Plex-Client-Profile-Extra');
  assert.match(profile, /type=musicProfile&context=streaming&protocol=hls&container=mpegts&audioCodec=aac/, 'still audio only, as AAC over HLS');
  assert.doesNotMatch(profile, /samplingRate/);
  // Only the exact word counts.
  await request('/api/start?key=7&quality=low&playbackId=music-other-rate&rate=anything', { cookie });
  assert.match(callsTo('/music/:/transcode/universal/decision').at(-1).url.searchParams.get('X-Plex-Client-Profile-Extra'), /list=48000/);
});

test('a track plays through Plex\'s music transcoder, as audio only, and is stopped there', async () => {
  const cookie = await signIn();
  const started = await request('/api/start?key=7&quality=low&playbackId=music-play', { cookie });
  assert.equal(started.status, 200, started.text);
  const variant = started.text.split('\n').find(line => line.startsWith('/proxy/'));
  assert.match(variant, /^\/proxy\/music\/:\/transcode\/universal\/session\/[\w-]+\/base\/index\.m3u8$/);
  const sessionId = /session\/([\w-]+)\//.exec(variant)[1];

  const decision = callsTo('/music/:/transcode/universal/decision').at(-1);
  assert.equal(decision.url.searchParams.get('path'), '/library/metadata/7');
  assert.equal(decision.url.searchParams.get('protocol'), 'hls');
  assert.equal(decision.url.searchParams.get('musicBitrate'), '128', 'the low tier');
  assert.equal(decision.url.searchParams.get('directPlay'), '0');
  assert.match(decision.url.searchParams.get('X-Plex-Client-Profile-Extra'), /type=musicProfile&context=streaming&protocol=hls&container=mpegts&audioCodec=aac/);
  assert.match(decision.url.searchParams.get('X-Plex-Client-Profile-Extra'), /name=audio\.samplingRate&list=48000/);
  assert.equal(callsTo('/video/:/transcode/universal/decision').filter(call => call.url.searchParams.get('path') === '/library/metadata/7').length, 0, 'not the video transcoder');

  const media = await request(variant, { cookie });
  assert.equal(media.status, 200);
  const segment = media.text.split('\n').find(line => line.startsWith('/proxy/'));
  assert.match(segment, new RegExp(`music/:/transcode/universal/session/${sessionId}/base/00000\\.ts$`));
  assert.equal((await request(segment, { cookie })).bytes, 188);
  // Nobody else's session, and nothing outside the viewer's own music stream.
  assert.equal((await request('/proxy/music/:/transcode/universal/session/someone-else/base/00000.ts', { cookie })).status, 403);
  assert.equal((await request('/proxy/music/:/library/parts/1/file.flac', { cookie })).status, 403);

  // The next track is the next one on the album; the last has none.
  const after = await request('/api/library/next/7', { cookie });
  assert.deepEqual(after.json.next, { ratingKey: '8', title: 'Song 8', season: 1, episode: 3 });
  const details = (await request('/api/library/item/7', { cookie })).json;
  assert.deepEqual([details.type, details.artist, details.album], ['track', 'An Artist', 'An Album']);

  // Playlists, a playlist's tracks, and artists like an artist, through the routes the pages use.
  assert.deepEqual((await request('/api/library/playlists', { cookie })).json.map(playlist => [playlist.type, playlist.title]), [['playlist', 'Fun']]);
  assert.deepEqual((await request('/api/library/playlist/900/items', { cookie })).json.map(track => [track.type, track.episode]), [['track', 1]]);
  assert.deepEqual((await request('/api/library/similar/100', { cookie })).json.sections.map(section => section.title), ['Similar Artists']);
  assert.deepEqual((await request('/api/library/popular/100', { cookie })).json.map(track => [track.title, track.episode]), [['A Song', 1]]);
  assert.deepEqual((await request('/api/library/similar-tracks/7', { cookie })).json.map(track => track.title), ['Close One']);
  assert.equal((await request('/api/library/playlist/x/items', { cookie })).status, 400, 'ids are checked');

  // Its lyrics: which sets there are, and one of them as lines with times.
  assert.deepEqual((await request('/api/library/lyrics/7', { cookie })).json, { tracks: [{ id: '70', label: 'LyricFind', timed: true }] });
  const lyric = await request('/api/library/lyric/7/70', { cookie });
  assert.deepEqual(lyric.json, { timed: true, lines: [{ startMs: 2000, text: 'La la' }] });
  assert.equal(lyric.headers['cache-control'], 'private, max-age=600');
  assert.equal((await request('/api/library/lyric/7/71', { cookie })).status, 404, 'not one of this track\'s lyrics');
  assert.equal((await request('/api/library/lyric/7/x', { cookie })).status, 400);

  // Ending it stops the music transcode, not the video one.
  const before = callsTo('/video/:/transcode/universal/stop').length;
  assert.equal((await request('/api/auth/logout', { method: 'POST', cookie })).status, 200);
  assert.equal(callsTo('/music/:/transcode/universal/stop').at(-1).url.searchParams.get('session'), sessionId);
  assert.equal(callsTo('/video/:/transcode/universal/stop').length, before);
});

test('the browse page is isolated so it can hold the music player in a frame, and the player may be framed by this site only', async () => {
  const cookie = await signIn();
  for (const page of ['/browse', '/browse.html']) {
    const browse = await request(page, { cookie });
    assert.equal(browse.headers['cross-origin-opener-policy'], 'same-origin', page);
    assert.equal(browse.headers['cross-origin-embedder-policy'], 'credentialless', `${page}: pictures from elsewhere still load, without cookies`);
    assert.equal(browse.headers['x-frame-options'], 'DENY', `${page} itself is never framed`);
    assert.match(browse.headers['content-security-policy'], /frame-ancestors 'none'/);
  }
  const player = await request('/canvas2', { cookie });
  assert.equal(player.headers['cross-origin-embedder-policy'], 'require-corp');
  assert.equal(player.headers['x-frame-options'], 'SAMEORIGIN');
  assert.match(player.headers['content-security-policy'], /frame-ancestors 'self'/);
  assert.equal((await request('/detail', { cookie })).headers['cross-origin-embedder-policy'], undefined, 'other pages are as they were');
});

test('limit plugins receive the source-derived account key', async () => {
  globalThis.__limitKeys.length = 0;
  const cookie = await signIn();
  const me = await request('/api/auth/me', { cookie });
  assert.deepEqual(me.json.quota, { remainingSeconds: 3600, resetAt: '2026-11-16T00:00:00.000Z', breakdown: [{ label: 'Allowance', seconds: 3000 }] },
    'only the documented quota fields and well-formed breakdown rows reach the browser');
  assert.match(me.json.accountId, /^FSC-[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){3}$/, 'a public code, not the Plex account ID');
  assert.doesNotMatch(me.json.accountId, /plex/i);
  assert.deepEqual(globalThis.__limitKeys, [
    ['account', 'plex', '1', 'plex:1', 'string'],
    ['quota', 'plex:1'],
  ]);
});

test('plugins find and name accounts through core, including by exact email', async () => {
  await signIn();
  const accounts = globalThis.__accounts;
  const owner = { key: 'plex:1', label: 'Owner', detail: 'Plex account 1', source: 'Plex' };
  assert.deepEqual(await accounts.search('owner@example.test'), [owner]);
  assert.deepEqual(await accounts.search('own'), [owner]);
  assert.deepEqual(await accounts.search('owner@example'), [], 'only the exact email matches');
  // An ID that hasn't signed in yet can still be chosen.
  assert.deepEqual(await accounts.search('999'), [{ key: 'plex:999', label: 'Plex account 999', detail: 'Plex account 999', source: 'Plex' }]);
  // The raw key still works for an administrator who has it.
  assert.deepEqual(await accounts.search('plex:1'), [owner]);
  assert.deepEqual(await accounts.search('PLEX:999'), [{ key: 'plex:999', label: 'Plex account 999', detail: 'Plex account 999', source: 'Plex' }]);
  assert.deepEqual(await accounts.search('plex:'), []);
  assert.deepEqual(await accounts.describe('plex:1'), owner);
  assert.equal(await accounts.describe('jellyfin:elsewhere'), null);
  assert.equal(await accounts.describe('1'), null);
});

test('core counts music minutes apart from video: the media server says which, and the plugin hooks are told', () => {
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /recordUsage\(key,seconds,detail\);\s+notify\(usageListeners,key,seconds,detail\);/);
  assert.match(server, /kind = state\.active\?\.kind \?\? null;/);
  assert.match(server, /if \(kind === 'music'\) watchTimeMeter\.setKind\(viewerFor\(req\), String\(req\.query\.playbackId \|\| 'legacy'\), 'music'\);/);
});

let signedInOnce;
const sharedSignIn = () => (signedInOnce ??= signIn()); // sign-ins are limited per address

test('Plex refusing to mark an item is a failure, not a success, and is tried again', async t => {
  const cookie = await sharedSignIn();
  t.after(() => answers.clear());
  answers.set('/:/scrobble', () => new Response('', { status: 500 }));
  assert.equal((await request('/api/library/watched/5', { method: 'POST', cookie })).status, 502);
  const finished = { method: 'POST', cookie, body: { ratingKey: '60', timeMs: 99000, durationMs: 100000, state: 'playing' } };
  assert.equal((await request('/api/library/progress', finished)).status, 502);
  answers.clear();
  calls.length = 0;
  assert.equal((await request('/api/library/progress', finished)).status, 200);
  assert.equal(callsTo('/:/scrobble').length, 1);
  answers.set('/:/progress', () => new Response('', { status: 401 }));
  assert.equal((await request('/api/library/progress', { ...finished, body: { ratingKey: '60', timeMs: 5000, durationMs: 100000, state: 'paused' } })).status, 502);
});

test('two reports arriving together past the watched point count one play', async () => {
  const cookie = await sharedSignIn();
  calls.length = 0;
  const body = { ratingKey: '80', timeMs: 99000, durationMs: 100000, state: 'playing' };
  await Promise.all([1, 2].map(() => request('/api/library/progress', { method: 'POST', cookie, body })));
  assert.equal(callsTo('/:/scrobble').length, 1);
});

test('marking watched and Continue Watching work without the server\'s account list', async t => {
  const cookie = await sharedSignIn();
  t.after(() => answers.clear());
  answers.set('/api/v2/home/users', () => new Response('', { status: 503 })); // plex.tv is down
  answers.set('/accounts', () => new Response('', { status: 401 }));
  answers.set('/hubs/sections/1', () => Response.json({ MediaContainer: { Hub: [{ hubIdentifier: 'movie.inprogress', Metadata: [{ ratingKey: '5', type: 'movie', title: 'Test Movie', lastViewedAt: 1 }] }] } }));
  for (const id of [4, 5]) answers.set(`/hubs/sections/${id}`, () => Response.json({ MediaContainer: {} }));
  calls.length = 0;
  assert.equal((await request('/api/library/watched/5', { method: 'POST', cookie })).status, 200);
  assert.equal(callsTo('/:/scrobble').length, 1);
  assert.equal((await request('/api/library/unwatched/5', { method: 'POST', cookie })).status, 200);
  const row = await request('/api/library/ondeck', { cookie });
  assert.equal(row.status, 200);
  assert.deepEqual(row.json.map(item => item.ratingKey), ['5']);
});

test('a profile with no libraries gets an empty page', async t => {
  const cookie = await sharedSignIn();
  t.after(() => answers.clear());
  answers.set('/library/sections', () => Response.json({ MediaContainer: { size: 0 } }));
  assert.deepEqual((await request('/api/library/libraries', { cookie })).json, []);
});

test('a media server slow to start a stream is something to wait for, not a refusal', async t => {
  const cookie = await sharedSignIn();
  t.after(() => answers.clear());
  answers.set('/video/:/transcode/universal/decision', () => { throw new DOMException('timed out', 'TimeoutError'); });
  const slow = await request('/api/start?key=5', { cookie });
  assert.equal(slow.status, 503);
  assert.equal(slow.json.code, 'MEDIA_SERVER_SLOW');
});

test('the sign-in page can be reached while a sign-in the server no longer takes is still there', async () => {
  const cookie = await sharedSignIn();
  assert.equal((await request('/login', { cookie })).status, 302);
  assert.notEqual((await request('/login?again=1', { cookie })).status, 302);
});
