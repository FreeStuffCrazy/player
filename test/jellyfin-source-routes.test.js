import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import { createCookieSealer } from '../session-cookie.js';

// A Jellyfin-only install (no Plex) driven end to end through the real
// server: sign-in, browsing, playback through the proxy, watch state,
// limits and admin. Jellyfin is mocked; nothing leaves the process.
const temporary = mkdtempSync(path.join(tmpdir(), 'tesladash-jellyfin-test-'));
const SECRET = 'test-only-secret-with-at-least-32-characters';
const SERVER = 'a'.repeat(32);
const USER = 'b'.repeat(32);
const LIB = 'c'.repeat(32);
const SHOWS = 'd'.repeat(32);
const HOME_VIDEOS = '7'.repeat(32);
const MUSIC_VIDEOS = '8'.repeat(32);
const MOVIE = 'e'.repeat(32);
const EPISODE = 'f'.repeat(32);
const PLAY = '1'.repeat(32);
const MUSIC = '0'.repeat(32);
const ARTIST = '3'.repeat(32);
const ALBUM = '4'.repeat(32);
const TRACK = '5'.repeat(32);
const PLAYLISTS = '9'.repeat(30) + 'aa';
const TRACK_DASHED = `${TRACK.slice(0, 8)}-${TRACK.slice(8, 12)}-${TRACK.slice(12, 16)}-${TRACK.slice(16, 20)}-${TRACK.slice(20)}`;
const DASHED = `${MOVIE.slice(0, 8)}-${MOVIE.slice(8, 12)}-${MOVIE.slice(12, 16)}-${MOVIE.slice(16, 20)}-${MOVIE.slice(20)}`;
const pluginPath = path.join(temporary, 'limits-plugin.js');
writeFileSync(pluginPath, `
export default {
  getQuotaStatus(key) { globalThis.__limitKeys.push(key); return { remainingSeconds: 3600 }; },
  getAccountKey(session, key) { globalThis.__sessions.push(session.sourceType); return key; },
  registerRoutes(_app, context) {
    globalThis.__accounts = context.accounts;
    context.admin.registerTab({ id: 'test', label: 'Test', file: ${JSON.stringify(pluginPath)} });
  },
};
`);
Object.assign(globalThis, { __limitKeys: [], __sessions: [] });
Object.assign(process.env, {
  DATA_DIR: temporary, NODE_ENV: 'development', SESSION_SECRET: SECRET,
  PLEX_URL: '', EMBY_URL: '', JELLYFIN_URL: 'https://jf.example', JELLYFIN_NAME: 'Home Jellyfin',
  APP_ORIGIN: 'https://dash.example', TRUST_PROXY: '', FREESTUFFCRAZY_PLUGINS_DIR: '',
  FREESTUFFCRAZY_PLUGIN_MODULES: pathToFileURL(pluginPath).href,
  FREESTUFFCRAZY_ADMIN: `jellyfin:${USER}:Sam`,
  FREESTUFFCRAZY_ADMIN_TOKEN_SHA256: createHash('sha256').update('x'.repeat(64)).digest('hex'),
});

const KID = '9'.repeat(31) + '8';
// user: who the next sign-in is; tokenUsers maps each issued token to its user.
const jellyfin = { quickConnect: true, approved: false, administrator: false, otherServer: false, extraMasterLines: '', tokens: 0,
  user: { Id: USER, Name: 'Sam' }, tokenUsers: new Map() };
const LIVE_CHANNEL = 'c'.repeat(32);
const calls = [];
// Media playlist requests that time out first, as when Jellyfin waits on a drive spinning up.
let coldDriveTimeouts = 0;
const originalFetch = globalThis.fetch;
globalThis.fetch = async (value, options = {}) => {
  const url = new URL(value);
  const body = options.body ? JSON.parse(options.body) : null;
  calls.push({ url, method: options.method || 'GET', headers: options.headers || {}, body });
  const json = data => Response.json(data);
  const p = url.pathname;
  const m = options.method || 'GET';
  if (url.origin !== 'https://jf.example') throw new Error(`Unexpected upstream ${url.origin}`);
  if (p === '/System/Info/Public') return json({ Id: SERVER, ServerName: 'container-name' });
  if (p === '/QuickConnect/Enabled') return json(jellyfin.quickConnect);
  if (p === '/QuickConnect/Initiate') return json({ Secret: 'qc-secret', Code: '123456' });
  if (p === '/QuickConnect/Connect') return json({ Authenticated: jellyfin.approved && url.searchParams.get('secret') === 'qc-secret' });
  const signedIn = { AccessToken: `jf-token-${++jellyfin.tokens}`, ServerId: jellyfin.otherServer ? '9'.repeat(32) : SERVER, User: jellyfin.user };
  jellyfin.tokenUsers.set(signedIn.AccessToken, jellyfin.user);
  if (p === '/Users/AuthenticateWithQuickConnect') return json(signedIn);
  if (p === '/Users/AuthenticateByName') return body.Pw === 'right' ? json(signedIn) : new Response('', { status: 401 });
  if (p === '/Users/Me') {
    const user = jellyfin.tokenUsers.get(/Token="([^"]+)"/.exec(options.headers.Authorization)?.[1]);
    return user ? json({ ...user, Policy: { IsAdministrator: jellyfin.administrator } }) : new Response('', { status: 401 });
  }
  if (p === '/UserViews') return json({ Items: [
    { Id: LIB, Name: 'Movies', CollectionType: 'movies' },
    { Id: SHOWS, Name: 'Shows', CollectionType: 'tvshows' },
    { Id: '0'.repeat(32), Name: 'Music', CollectionType: 'music' },
    { Id: PLAYLISTS, Name: 'Playlists', CollectionType: 'playlists' },
    { Id: HOME_VIDEOS, Name: 'Home', CollectionType: 'homevideos' },
    { Id: MUSIC_VIDEOS, Name: 'Clips', CollectionType: 'musicvideos' },
  ] });
  const movie = { Id: MOVIE, Name: 'Test Movie', Type: 'Movie', ProductionYear: 2020, RunTimeTicks: 60 * 60 * 1e7,
    UserData: { PlaybackPositionTicks: 90 * 1e7 }, ImageTags: { Primary: 'tag' }, BackdropImageTags: ['b'] };
  const episode = { Id: EPISODE, Name: 'Pilot', Type: 'Episode', SeriesName: 'Show', ParentIndexNumber: 1, IndexNumber: 2,
    RunTimeTicks: 30 * 60 * 1e7, UserData: {}, ImageTags: { Primary: 'tag' } };
  // A music library: one artist with one album of one track.
  const artist = { Id: ARTIST, Name: 'The Band', SortName: 'band', Type: 'MusicArtist', ImageTags: { Primary: 'tag' }, SongCount: 1 };
  const album = { Id: ALBUM, Name: 'The Record', Type: 'MusicAlbum', ProductionYear: 2021, ImageTags: { Primary: 'tag' }, AlbumArtist: 'The Band',
    AlbumArtists: [{ Id: ARTIST, Name: 'The Band' }], ChildCount: 1 };
  const track = { Id: TRACK, Name: 'The Song', Type: 'Audio', IndexNumber: 2, ParentIndexNumber: 1, Album: 'The Record', AlbumId: ALBUM, AlbumPrimaryImageTag: 'tag',
    Artists: ['The Band'], AlbumArtist: 'The Band', AlbumArtists: [{ Id: ARTIST, Name: 'The Band' }], ArtistItems: [{ Id: ARTIST, Name: 'The Band' }],
    RunTimeTicks: 200 * 1e7, UserData: {}, ImageTags: {}, MediaSources: [{ MediaStreams: [{ Type: 'Audio', Codec: 'flac' }] }] };
  // Genres: the music library has one; the first call lists it (a library with none would not offer the Genres view).
  if (p === '/MusicGenres') return json({ TotalRecordCount: 1, Items: [{ Id: 'genre1', Name: 'Rock', SortName: 'rock' }] });
  if (p === '/Artists/AlbumArtists') return json({ TotalRecordCount: 1, Items: [artist] });
  if (p === `/Artists/${ARTIST}/Similar`) return json({ Items: [{ ...artist, Id: '6'.repeat(32), Name: 'Another Band' }] });
  if (p === `/Items/${TRACK}/InstantMix`) return json({ Items: [track, { ...track, Id: '7'.repeat(31) + 'a', Name: 'Next Song' }] });
  if (p === `/Audio/${TRACK}/Lyrics`) return json({ Lyrics: [{ Start: 10 * 1e7, Text: 'First line' }, { Start: 20 * 1e7, Text: 'Second line' }] });
  if (p === `/Items/${ARTIST}`) return json(artist);
  if (p === `/Items/${ALBUM}`) return json(album);
  if (p === `/Items/${TRACK}`) return json(track);
  if (p === '/Items' && url.searchParams.get('ParentId') === MUSIC) {
    const types = url.searchParams.get('IncludeItemTypes');
    return json({ TotalRecordCount: 1, Items: [types === 'MusicAlbum' ? album : track] });
  }
  // Tracks are found by who they are credited to and by their album's artist; here only the album's artist names this one.
  if (p === '/Items' && url.searchParams.get('AlbumArtistIds') === ARTIST) return json({ TotalRecordCount: 1, Items: [url.searchParams.get('IncludeItemTypes') === 'Audio' ? track : album] });
  if (p === '/Items' && url.searchParams.get('ArtistIds') === ARTIST) return json({ TotalRecordCount: 0, Items: [] });
  if (p === '/Items' && url.searchParams.get('ParentId') === ALBUM) return json({ TotalRecordCount: 1, Items: [track] });
  if (p === '/Items' && (url.searchParams.get('ArtistIds') || url.searchParams.get('AlbumArtistIds'))) return json({ TotalRecordCount: 0, Items: [] });
  // A playlist of a track, a film, an episode and a photo (which is not played here).
  if (p === `/Playlists/${'2'.repeat(32)}/Items`) return json({ Items: [track, movie, episode, { Id: '1'.repeat(31) + 'b', Name: 'Photo', Type: 'Photo' }] });
  if (p === `/Items/${TRACK}/PlaybackInfo`) return json({ PlaySessionId: PLAY, MediaSources: [{ Id: TRACK,
    TranscodingUrl: `/audio/${TRACK_DASHED}/main.m3u8?DeviceId=x&PlaySessionId=${PLAY}&ApiKey=jf-token&AudioBitrate=256000&SubtitleStreamIndex=-1` }] });
  if (p === `/audio/${TRACK_DASHED}/main.m3u8`) return new Response(`#EXTM3U\n#EXTINF:6.0,\nhls1/main/0.ts?PlaySessionId=${PLAY}\n#EXT-X-ENDLIST\n`, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
  if (p === `/audio/${TRACK_DASHED}/hls1/main/0.ts`) return new Response(new Uint8Array(188), { headers: { 'Content-Type': 'audio/mp2t' } });
  if (p === `/Items/${TRACK}/Images/Primary` || p === `/Items/${ALBUM}/Images/Primary` || p === `/Items/${ARTIST}/Images/Primary`) return new Response(new Uint8Array(20), { headers: { 'Content-Type': 'image/jpeg' } });
  // The Playlists folder holds a music playlist and a video one (a search for them can also turn up tracks, which are not playlists).
  if (p === '/Items' && url.searchParams.get('ParentId') === PLAYLISTS) return json({ TotalRecordCount: 3, Items: [
    { Id: '2'.repeat(32), Name: 'Road trip', Type: 'Playlist', MediaType: 'Audio', ChildCount: 3, ImageTags: {} },
    { Id: '8'.repeat(32), Name: 'Movie night', Type: 'Playlist', MediaType: 'Video', ChildCount: 5, ImageTags: {} },
    { Id: '6'.repeat(32), Name: 'Stray track', Type: 'Audio', MediaType: 'Audio', ImageTags: {} }] });
  if (p === '/Items' && url.searchParams.get('ParentId') === LIB) return json({ TotalRecordCount: 1, Items: [movie] });
  if (p === `/MediaSegments/${MOVIE}`) return json({ TotalRecordCount: 1, Items: [{ Id: 'x', ItemId: MOVIE, Type: 'Intro', StartTicks: 120_000_000, EndTicks: 900_000_000 }] });
  if (p === `/Items/${MOVIE}`) return json({ ...movie, Overview: 'About it', Genres: ['Drama'],
    MediaSources: [{ Id: MOVIE, DefaultAudioStreamIndex: 1, MediaStreams: [{ Type: 'Video', Codec: 'hevc', Width: 3840, Height: 2160 },
      { Type: 'Audio', Index: 1, Language: 'eng', DisplayTitle: 'English - AC3 - 5.1', Codec: 'ac3', Channels: 6 },
      { Type: 'Audio', Index: 5, Language: 'jpn', DisplayTitle: 'Japanese - AAC - Stereo', Codec: 'aac', Channels: 2 },
      { Type: 'Audio', Index: 6, Language: 'eng', Title: 'Director\'s Commentary', DisplayTitle: 'English - Commentary - AAC', Codec: 'aac', Channels: 2 },
      { Type: 'Subtitle', Index: 2, Codec: 'subrip', Language: 'eng', DisplayTitle: 'English - SubRip', IsTextSubtitleStream: true, IsDefault: true },
      { Type: 'Subtitle', Index: 3, Codec: 'pgssub', Language: 'ger', DisplayTitle: 'German - PGSSUB', IsTextSubtitleStream: false },
      { Type: 'Subtitle', Index: 4, Codec: 'ass', DisplayTitle: 'Forced', IsTextSubtitleStream: true, IsForced: true }] }] });
  if (p === `/Videos/${MOVIE}/${MOVIE}/Subtitles/2/0/Stream.vtt`) return new Response('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n', { headers: { 'Content-Type': 'text/vtt' } });
  if (p === `/Items/${MOVIE}/Images/Primary`) return new Response(new Uint8Array(20), { headers: { 'Content-Type': 'image/jpeg' } });
  if (p === '/UserItems/Resume') return json({ Items: url.searchParams.get('ParentId') === LIB ? [movie] : [] });
  if (p === '/Shows/NextUp') return json({ Items: [episode] });
  if (p === `/Items/${MOVIE}/PlaybackInfo`) return json({ PlaySessionId: PLAY, MediaSources: [{ Id: MOVIE,
    TranscodingUrl: `/videos/${DASHED}/master.m3u8?DeviceId=x&MediaSourceId=${MOVIE}&PlaySessionId=${PLAY}&ApiKey=jf-token&SubtitleStreamIndex=3&SubtitleMethod=Encode&AudioBitrate=384000&VideoBitrate=616000` }] });
  if (p === `/videos/${DASHED}/master.m3u8`) return new Response(`#EXTM3U\n${jellyfin.extraMasterLines}#EXT-X-STREAM-INF:BANDWIDTH=1000000\nmain.m3u8?PlaySessionId=${PLAY}&api_key=jf-token&VideoCodec=h264\n`, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
  if (p === `/videos/${DASHED}/main.m3u8` && coldDriveTimeouts > 0) { coldDriveTimeouts -= 1; throw new DOMException('The operation timed out.', 'TimeoutError'); }
  if (p === `/videos/${DASHED}/main.m3u8`) return new Response(`#EXTM3U\n#EXTINF:3.0,\nhls1/main/0.ts?PlaySessionId=${PLAY}&runtimeTicks=0\n#EXT-X-ENDLIST\n`, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
  if (p === `/videos/${DASHED}/hls1/main/0.ts`) return new Response(new Uint8Array(188), { headers: { 'Content-Type': 'video/mp2t' } });
  if (p === '/LiveTv/Info' && jellyfin.liveInfoFails) return new Response('', { status: 500 });
  if (p === '/LiveStreams/Close' && jellyfin.closing) await jellyfin.closing;
  if (p === `/Items/${LIVE_CHANNEL}/PlaybackInfo` && jellyfin.tuning) await jellyfin.tuning();
  if (p === `/Items/${LIVE_CHANNEL}/PlaybackInfo` && jellyfin.tuneFails) return new Response('', { status: 500 });
  if (p === '/LiveTv/Info') return json({ IsEnabled: jellyfin.liveTv !== false });
  if (p === '/LiveTv/Channels') return json({ Items: [{ Id: LIVE_CHANNEL, Name: 'KGO', Number: '7', ImageTags: { Primary: 'x' }, CurrentProgram: { Name: 'News', StartDate: '2026-12-22T05:00:00Z', EndDate: '2026-12-22T06:00:00Z' } }] });
  if (p === '/LiveTv/Programs') return json({ Items: [{ ChannelId: LIVE_CHANNEL, Name: 'News', EpisodeTitle: 'Tonight', Overview: 'The day', StartDate: '2026-12-22T05:00:00Z', EndDate: '2026-12-22T06:00:00Z' }, { ChannelId: 'f'.repeat(32), Name: 'Other', StartDate: '2026-12-22T05:00:00Z', EndDate: '2026-12-22T06:00:00Z' }] });
  if (p === `/Items/${LIVE_CHANNEL}/PlaybackInfo`) return json({ PlaySessionId: PLAY, MediaSources: [{ Id: LIVE_CHANNEL, LiveStreamId: 'live-stream-1',
    TranscodingUrl: `/videos/${DASHED}/stream.ts?DeviceId=x&MediaSourceId=${LIVE_CHANNEL}&PlaySessionId=${PLAY}&ApiKey=jf-token&LiveStreamId=live-stream-1&VideoBitrate=616000` }] });
  if (p === `/videos/${DASHED}/stream.ts` && jellyfin.streamFails) return new Response('', { status: 500 });
  if (p === `/videos/${DASHED}/stream.ts`) return new Response(new Uint8Array(188), { headers: { 'Content-Type': 'video/mp2t' } });
  if (p === '/LiveStreams/Close') return new Response(null, { status: 204 });
  if (['/Sessions/Playing', '/Sessions/Playing/Progress', '/Sessions/Playing/Stopped', '/Sessions/Logout', '/Videos/ActiveEncodings'].includes(p)) return new Response(null, { status: 204 });
  if (p === `/UserPlayedItems/${MOVIE}`) return json({ Played: m === 'POST' });
  throw new Error(`Unexpected mocked Jellyfin request: ${m} ${p}`);
};
const { app } = await import('../server.js');
after(() => { globalThis.fetch = originalFetch; rmSync(temporary, { recursive: true, force: true }); });

function request(url, { method = 'GET', body, cookie = '', onResponse } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new Socket();
    socket.encrypted = true;
    const req = new IncomingMessage(socket);
    req.url = url; req.method = method;
    const payload = body === undefined ? null : JSON.stringify(body);
    req.headers = { host: 'dash.example', origin: 'https://dash.example', cookie, ...(payload ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) } : {}) };
    const res = new ServerResponse(req);
    onResponse?.(res);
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
const callsTo = (pathname, method) => calls.filter(call => call.url.pathname === pathname && (!method || call.method === method));

async function signIn() {
  jellyfin.approved = true;
  const start = await request('/api/auth/jellyfin/start', { method: 'POST' });
  const poll = await request('/api/auth/jellyfin/poll', { cookie: cookieFrom(start, 'freeStuffCrazyPlayerJellyfinLogin') });
  assert.equal(poll.json.authenticated, true);
  return cookieFrom(poll, 'freeStuffCrazyPlayerSession');
}
// Sign-in is rate limited, so most tests share one session.
let shared = null;
const session = async () => (shared ??= await signIn());

test('the login page is offered only the configured backend, and nothing else is public', async () => {
  assert.deepEqual((await request('/api/auth/sources')).json, [{ id: 'jellyfin', type: 'jellyfin', name: 'Jellyfin', askServer: false, serverRequired: false }]);
  assert.equal((await request('/api/library/libraries')).status, 401);
  assert.equal((await request('/api/auth/plex/pin', { method: 'POST' })).status, 401, 'no Plex routes without Plex');
});

test('Quick Connect sign-in waits for approval, checks the server and stores the credential under Jellyfin', async () => {
  jellyfin.approved = false;
  const start = await request('/api/auth/jellyfin/start', { method: 'POST' });
  assert.deepEqual(start.json, { mode: 'quickconnect', code: '123456', serverName: 'Home Jellyfin' });
  const login = cookieFrom(start, 'freeStuffCrazyPlayerJellyfinLogin');
  assert.doesNotMatch(login, /qc-secret/, 'the secret stays encrypted');
  assert.deepEqual((await request('/api/auth/jellyfin/poll', { cookie: login })).json, { authenticated: false, pending: true });
  assert.equal((await request('/api/auth/jellyfin/poll')).status, 400, 'polling needs the login cookie');

  jellyfin.approved = true;
  jellyfin.otherServer = true;
  assert.equal((await request('/api/auth/jellyfin/poll', { cookie: login })).status, 502, 'a token for another server is refused');
  jellyfin.otherServer = false;
  const done = await request('/api/auth/jellyfin/poll', { cookie: login });
  assert.equal(done.json.authenticated, true);
  const payload = createCookieSealer(SECRET).open('session', decodeURIComponent(cookieFrom(done, 'freeStuffCrazyPlayerSession').split('=')[1]));
  assert.equal(payload.active, 'jellyfin');
  assert.equal(payload.creds.jellyfin.type, 'jellyfin');
  assert.equal(payload.creds.jellyfin.serverId, SERVER);
  assert.equal(payload.creds.jellyfin.userId, USER);
  assert.match(payload.creds.jellyfin.accessToken, /^jf-token-/);

  const me = await request('/api/auth/me', { cookie: cookieFrom(done, 'freeStuffCrazyPlayerSession') });
  assert.equal(me.json.title, 'Sam');
  assert.deepEqual(me.json.source, { id: 'jellyfin', type: 'jellyfin', name: 'Jellyfin' });
  assert.equal(me.json.profiles, false, 'no Plex Home profiles to switch between');
});

test('the password form is used when the server has Quick Connect turned off', async () => {
  jellyfin.quickConnect = false;
  try {
    const start = await request('/api/auth/jellyfin/start', { method: 'POST' });
    assert.deepEqual(start.json, { mode: 'password', serverName: 'Home Jellyfin' });
    const login = cookieFrom(start, 'freeStuffCrazyPlayerJellyfinLogin');
    assert.equal((await request('/api/auth/jellyfin/password', { method: 'POST', cookie: login, body: { username: 'sam', password: 'wrong' } })).status, 401);
    const done = await request('/api/auth/jellyfin/password', { method: 'POST', cookie: login, body: { username: 'sam', password: 'right' } });
    assert.equal(done.json.authenticated, true);
    assert.equal(callsTo('/Users/AuthenticateByName').at(-1).body.Username, 'sam');
  } finally {
    jellyfin.quickConnect = true;
  }
});

test('a library of films is asked for a page at a time, in a fixed order, without the summaries', async () => {
  const cookie = await session();
  assert.equal((await request(`/api/library/library/${LIB}?sort=titleSort&start=1000&size=1000`, { cookie })).status, 200);
  const sent = callsTo('/Items').at(-1).url.searchParams;
  assert.equal(sent.get('StartIndex'), '1000');
  assert.equal(sent.get('Limit'), '1000');
  assert.equal(sent.get('SortBy'), 'SortName,DateCreated');
  assert.doesNotMatch(sent.get('Fields'), /Overview|Genres/);
});

test('a failed load says what the media server answered, under a reference that is in the log', async () => {
  const cookie = await session();
  const logged = [];
  const original = console.error;
  const mocked = globalThis.fetch;
  console.error = (...args) => logged.push(args.join(' '));
  globalThis.fetch = async (value, init) => (new URL(value).pathname === '/Items' ? new Response('secret detail', { status: 500 }) : mocked(value, init));
  try {
    const failed = await request(`/api/library/library/${LIB}?sort=titleSort&start=1000&size=1000`, { cookie });
    assert.equal(failed.status, 502);
    assert.equal(failed.json.code, 'MEDIA_SERVER_ERROR');
    assert.equal(failed.json.upstreamStatus, 500);
    assert.equal(failed.json.error, 'Jellyfin answered with an error (HTTP 500)');
    assert.match(failed.json.ref, /^[0-9a-f]{6}$/);
    const line = logged.find(entry => entry.includes(`ref=${failed.json.ref}`));
    assert.match(line, new RegExp(`GET /api/library/library/${LIB} server=jellyfin via=direct code=MEDIA_SERVER_ERROR status=500 start=1000 ms=\\d+`));
    assert.doesNotMatch(failed.text + line, /secret detail/);
  } finally { console.error = original; globalThis.fetch = mocked; }
});

test('a library the server answers 500 for is asked for again more simply, and the log says whether that helped', async () => {
  const cookie = await session();
  const logged = [];
  const mocked = globalThis.fetch;
  const { warn, error } = console;
  console.warn = console.error = (...args) => logged.push(args.join(' '));
  const lists = [];
  let fails = params => params.has('Fields');
  globalThis.fetch = async (value, init) => {
    const url = new URL(value);
    if (url.pathname !== '/Items' && url.pathname !== '/Artists/AlbumArtists') return mocked(value, init);
    lists.push(url.searchParams);
    return fails(url.searchParams) ? new Response('', { status: 500 }) : Response.json({ TotalRecordCount: 0, Items: [] });
  };
  const list = (id, extra = '') => request(`/api/library/library/${id}?sort=titleSort&start=0&size=1000${extra}`, { cookie });
  try {
    const sent = () => lists.map(params => [params.get('IncludeItemTypes'), params.has('Fields')]);
    // The very same list without the extra fields, never grouped into collections either way.
    assert.equal((await list(SHOWS)).status, 200);
    const everything = 'Movie,Series,Video,MusicVideo';
    assert.deepEqual(sent(), [[everything, true], [everything, false]]);
    for (const params of lists) assert.equal(params.get('CollapseBoxSetItems'), 'false');
    for (const same of ['ParentId', 'Recursive', 'IncludeItemTypes', 'SortBy', 'SortOrder', 'StartIndex', 'Limit', 'userId']) assert.equal(lists[1].get(same), lists[0].get(same), same);
    assert.match(logged.at(-1), new RegExp(`^\\[upstream\\] simpler-list library=${SHOWS} server=jellyfin via=direct after=500 tried=plain result=ok start=0 ms=\\d+$`));
    // One failure may be a passing one: the usual request gets another chance, and only then is the simpler one kept to.
    lists.length = 0;
    await list(SHOWS); await list(SHOWS);
    assert.deepEqual(sent(), [[everything, true], [everything, false], [everything, false]]);
    // A server that cannot do that either: only what the library holds, and every later page of the list the same way.
    fails = params => params.get('IncludeItemTypes') === everything;
    lists.length = 0;
    const from = start => request(`/api/library/library/${HOME_VIDEOS}?sort=titleSort&start=${start}&size=1000`, { cookie });
    assert.equal((await from(0)).status, 200);
    assert.deepEqual(sent().at(-1), ['Movie,Video,MusicVideo', false]);
    lists.length = 0;
    assert.equal((await from(1000)).status, 200);
    assert.deepEqual(sent(), [['Movie,Video,MusicVideo', false]]);
    // Still so for someone who comes back to the list hours later.
    const { now } = Date;
    Date.now = () => now() + 12 * 60 * 60 * 1000;
    try {
      lists.length = 0;
      assert.equal((await from(2000)).status, 200);
      assert.deepEqual(sent(), [['Movie,Video,MusicVideo', false]]);
    } finally { Date.now = now; }
    // A list started again after one failure tries the usual way first.
    lists.length = 0;
    await from(0);
    assert.deepEqual(sent()[0], [everything, true]);
    // A remembered way that stops working gives way to the usual one when the list is started again.
    fails = params => params.get('IncludeItemTypes') !== everything;
    lists.length = 0;
    assert.equal((await from(0)).status, 200);
    assert.deepEqual(sent(), [['Movie,Video,MusicVideo', false], [everything, true]]);
    fails = params => params.get('IncludeItemTypes') === everything;
    // But a list begun the usual way is never carried on with a different one: its pages would not line up.
    lists.length = 0;
    assert.equal((await request(`/api/library/library/${MUSIC_VIDEOS}?sort=titleSort&start=1000&size=1000`, { cookie })).status, 502);
    assert.deepEqual(sent(), [[everything, true], [everything, false]]);
    // Music artists too, without the extra fields.
    fails = params => params.has('Fields');
    lists.length = 0;
    assert.equal((await list(MUSIC, '&view=artists')).status, 200);
    assert.deepEqual(lists.map(params => params.has('Fields')), [true, false]);
    lists.length = 0;
    await list(MUSIC, '&view=albums');
    assert.equal(lists.length, 2, 'each view is remembered for itself');
    // A server that fails every way: the first failure is shown.
    fails = () => true;
    lists.length = 0;
    const failed = await list(MUSIC_VIDEOS);
    assert.deepEqual([failed.status, failed.json.upstreamStatus, lists.length], [502, 500, 3]);
    assert.ok(logged.some(line => line.includes(`library=${MUSIC_VIDEOS}`) && line.includes('tried=narrow result=500')));
    // Other failures are not retried.
    globalThis.fetch = async (value, init) => (new URL(value).pathname === '/Items' ? (lists.push(1), new Response('', { status: 503 })) : mocked(value, init));
    lists.length = 0;
    assert.equal((await list(MUSIC_VIDEOS)).json.upstreamStatus, 503);
    assert.equal(lists.length, 1);
  } finally { globalThis.fetch = mocked; console.warn = warn; console.error = error; }
});

test('a list that times out stays on the page after a longer wait; other requests still lead to signing in', async () => {
  const cookie = await session();
  const mocked = globalThis.fetch;
  const original = console.error;
  const timeout = AbortSignal.timeout;
  const waits = [];
  console.error = () => {};
  AbortSignal.timeout = ms => { waits.push(ms); return timeout.call(AbortSignal, ms); };
  globalThis.fetch = async (value, init) => {
    if (['/Items', '/Items/Latest', '/UserItems/Resume'].includes(new URL(value).pathname) || new URL(value).pathname === `/Items/${MOVIE}`) throw new DOMException('slow', 'TimeoutError');
    return mocked(value, init);
  };
  try {
    const list = await request(`/api/library/library/${LIB}?sort=titleSort&start=1000&size=1000`, { cookie });
    assert.deepEqual([list.status, list.json.code, list.json.error], [502, 'MEDIA_SERVER_TIMEOUT', 'Jellyfin took too long to answer']);
    assert.ok(waits.includes(30000));
    for (const row of [`library/${LIB}/recentlyadded`, 'ondeck']) {
      const answer = await request(`/api/library/${row}`, { cookie });
      assert.notEqual(answer.json?.code, 'MEDIA_SERVER_UNREACHABLE', row);
    }
    waits.length = 0;
    assert.equal((await request(`/api/library/item/${MOVIE}`, { cookie })).json.code, 'MEDIA_SERVER_UNREACHABLE');
    assert.ok(!waits.includes(30000));
  } finally { globalThis.fetch = mocked; console.error = original; AbortSignal.timeout = timeout; }
});

test('browsing returns the same shapes the pages already use for Plex', async () => {
  const cookie = await session();
  assert.deepEqual((await request('/api/library/libraries', { cookie })).json,
    [{ id: LIB, title: 'Movies', type: 'movie' }, { id: SHOWS, title: 'Shows', type: 'show' },
      { id: MUSIC, title: 'Music', type: 'music', views: [{ id: 'artists', label: 'Artists' }, { id: 'albums', label: 'Albums' }, { id: 'tracks', label: 'Tracks' }, { id: 'genres', label: 'Genres' }] },
      { id: HOME_VIDEOS, title: 'Home', type: 'video' }, { id: MUSIC_VIDEOS, title: 'Clips', type: 'video' }]);
  const { items } = (await request(`/api/library/library/${LIB}?sort=titleSort`, { cookie })).json;
  // A source without playlists, similar artists or lyrics answers with none, not an error.
  // Playlists are listed whatever they hold (and a stray track is not one).
  assert.deepEqual((await request('/api/library/playlists', { cookie })).json.map(playlist => [playlist.title, playlist.leafCount]), [['Road trip', 3], ['Movie night', 5]]);
  assert.deepEqual((await request(`/api/library/similar/${MOVIE}`, { cookie })).json, { sections: [] });
  assert.deepEqual((await request(`/api/library/lyrics/${MOVIE}`, { cookie })).json, { tracks: [] });
  assert.deepEqual((await request(`/api/library/popular/${MOVIE}`, { cookie })).json, []);
  assert.deepEqual((await request(`/api/library/similar-tracks/${MOVIE}`, { cookie })).json, []);
  // A source that cannot list by view or in pages answers as before, and junk in those fields is ignored.
  for (const extra of ['&view=albums&start=0&size=500', '&view=%3Cscript%3E&start=-1&size=abc', '&size=99999']) {
    const same = await request(`/api/library/library/${LIB}?sort=titleSort${extra}`, { cookie });
    assert.equal(same.status, 200, extra);
    assert.deepEqual(same.json.items.map(item => item.ratingKey), items.map(item => item.ratingKey), extra);
  }
  assert.equal(items[0].ratingKey, MOVIE);
  assert.equal(items[0].viewOffset, 90_000);
  assert.equal(items[0].durationMs, 3_600_000);
  assert.equal(items[0].duration, 60);
  assert.equal(new URLSearchParams(items[0].thumbnail.split('?')[1]).get('path'), `${MOVIE}/Primary`);
  assert.equal(callsTo('/Items').at(-1).url.searchParams.get('SortBy'), 'SortName');
  assert.equal(callsTo('/Items').at(-1).url.searchParams.get('IncludeItemTypes'), 'Movie,Series,Video,MusicVideo', 'a home video or a music video is listed too');

  const thumb = await request(items[0].thumbnail, { cookie });
  assert.equal(thumb.status, 200);
  assert.equal(thumb.headers['content-type'], 'image/jpeg');
  assert.match(thumb.headers.vary, /\bCookie\b/, 'a kept picture belongs to the session that fetched it');
  assert.equal((await request('/api/library/thumb?path=../../etc/Primary', { cookie })).status, 400);

  const details = (await request(`/api/library/item/${MOVIE}`, { cookie })).json;
  assert.equal(details.summary, 'About it');
  assert.equal(details.resolution, '3840x2160');
  assert.deepEqual(details.intro, { startMs: 12_000, endMs: 90_000 }, 'Jellyfin lists an intro as a media segment');
  assert.match(details.backdrop, /Backdrop/);
  assert.equal((await request('/api/library/item/12345', { cookie })).status, 400, 'Plex-style IDs are not Jellyfin IDs');

  const continueWatching = (await request('/api/library/ondeck', { cookie })).json;
  assert.deepEqual(continueWatching.map(item => [item.ratingKey, item.librarySectionId]), [[MOVIE, LIB], [EPISODE, SHOWS]]);
  assert.equal(continueWatching[1].showTitle, 'Show');
});

test('playback goes through the proxy with the token kept on the server', async () => {
  const cookie = await session();
  const started = await request(`/api/start?key=${MOVIE}&quality=low&playbackId=test-play`, { cookie });
  assert.equal(started.status, 200, started.text);
  assert.doesNotMatch(started.text, /jf-token|api_?key/i);
  const variant = started.text.split('\n').find(line => line.startsWith('/proxy/'));
  assert.match(variant, new RegExp(`^/proxy/videos/${DASHED}/main\\.m3u8\\?`));

  // The transcode asked Jellyfin for what the MCU2 can decode.
  const info = callsTo(`/Items/${MOVIE}/PlaybackInfo`).at(-1);
  const transcode = info.body.DeviceProfile.TranscodingProfiles[0];
  assert.deepEqual([transcode.VideoCodec, transcode.AudioCodec, transcode.Container, transcode.Protocol], ['h264', 'aac', 'ts', 'hls']);
  assert.match(info.headers.Authorization, /Token="jf-token-/);
  const master = callsTo(`/videos/${DASHED}/master.m3u8`).at(-1).url.searchParams;
  assert.equal(master.get('ApiKey'), null, 'the token goes in the header, not the URL');
  assert.equal(master.get('SubtitleStreamIndex'), '-1');
  assert.equal(master.get('SubtitleMethod'), null);
  assert.equal(master.get('AudioBitrate'), '128000');

  coldDriveTimeouts = 1;
  const slow = await request(variant, { cookie });
  assert.equal(slow.status, 503, 'a media server that has not answered in time is retried, not failed');
  assert.equal(slow.headers['retry-after'], '1');

  const media = await request(variant, { cookie });
  const segment = media.text.split('\n').find(line => line.startsWith('/proxy/'));
  assert.match(segment, new RegExp(`/hls1/main/0\\.ts\\?PlaySessionId=${PLAY}`));
  const bytes = await request(segment, { cookie });
  assert.equal(bytes.status, 200);
  assert.equal(bytes.bytes, 188);

  const otherSession = segment.replace(PLAY, '2'.repeat(32));
  assert.equal((await request(otherSession, { cookie })).status, 403, 'another play session is refused');
  assert.equal((await request(`${segment}&api_key=jf-token`, { cookie })).status, 403, 'a token in the URL is refused');
  assert.equal((await request(`/proxy/Users/${USER}?PlaySessionId=${PLAY}`, { cookie })).status, 403, 'only media paths are proxied');

  // Watch state, in Jellyfin ticks.
  await request('/api/library/progress', { method: 'POST', cookie, body: { ratingKey: MOVIE, timeMs: 30000, state: 'paused' } });
  const progress = callsTo('/Sessions/Playing/Progress').at(-1).body;
  assert.deepEqual([progress.ItemId, progress.PositionTicks, progress.IsPaused], [MOVIE, 300_000_000, true]);
  await request('/api/library/progress', { method: 'POST', cookie, body: { ratingKey: MOVIE, timeMs: 60000, state: 'stopped' } });
  assert.equal(callsTo('/Sessions/Playing/Stopped').at(-1).body.PositionTicks, 600_000_000);
  assert.equal((await request(`/api/library/watched/${MOVIE}`, { method: 'POST', cookie })).status, 200);
  assert.equal(callsTo(`/UserPlayedItems/${MOVIE}`, 'POST').length, 1);
  assert.equal((await request(`/api/library/unwatched/${MOVIE}`, { method: 'POST', cookie })).status, 200);
  assert.equal(callsTo(`/UserPlayedItems/${MOVIE}`, 'DELETE').length, 1);

  // Signing out stops the transcode and revokes the token.
  await request('/api/auth/logout', { method: 'POST', cookie });
  const stop = callsTo('/Videos/ActiveEncodings', 'DELETE').at(-1).url.searchParams;
  assert.equal(stop.get('playSessionId'), PLAY);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(callsTo('/Sessions/Logout', 'POST').length >= 1);
});

test('live TV: the channels and guide come from the server, one channel streams as MPEG-TS, and leaving frees the tuner', async () => {
  const cookie = await session();
  assert.deepEqual((await request('/api/library/live/available', { cookie })).json, { enabled: true });
  const channels = (await request('/api/library/live/channels', { cookie })).json;
  assert.equal(channels.enabled, true);
  assert.deepEqual(channels.channels.map(channel => [channel.id, channel.number, channel.name, channel.now?.title]), [[LIVE_CHANNEL, '7', 'KGO', 'News']]);
  assert.match(channels.channels[0].logo, /^\/api\/library\/thumb\?/);

  const start = Date.parse('2026-12-22T04:00:00Z');
  const guide = (await request(`/api/library/live/guide?ids=${LIVE_CHANNEL}&start=${start}&end=${start + 7200000}`, { cookie })).json;
  assert.deepEqual(Object.keys(guide.channels), [LIVE_CHANNEL], 'only the channels asked for');
  assert.deepEqual(guide.channels[LIVE_CHANNEL].programs.map(program => [program.title, program.description]), [['News: Tonight', 'The day']]);
  assert.equal(callsTo('/LiveTv/Programs').at(-1).url.searchParams.get('ChannelIds'), LIVE_CHANNEL);
  for (const bad of [`ids=nope&start=${start}&end=${start + 1000}`, `ids=${LIVE_CHANNEL}&start=${start}&end=${start}`, `ids=${LIVE_CHANNEL}&start=${start}&end=${start + 7 * 3600000}`]) {
    assert.equal((await request(`/api/library/live/guide?${bad}`, { cookie })).status, 400, bad);
  }

  const stream = await request(`/api/library/live/stream?channelId=${LIVE_CHANNEL}&quality=low&playbackId=live-play`, { cookie });
  assert.equal(stream.status, 200);
  assert.equal(stream.headers['content-type'], 'video/mp2t');
  assert.equal(stream.bytes, 188);
  const info = callsTo(`/Items/${LIVE_CHANNEL}/PlaybackInfo`).at(-1);
  assert.equal(info.url.searchParams.get('autoOpenLiveStream'), 'true');
  const transcode = info.body.DeviceProfile.TranscodingProfiles[0];
  assert.deepEqual([transcode.Container, transcode.Protocol], ['ts', 'http'], 'one continuous stream, not segments');
  const upstream = callsTo(`/videos/${DASHED}/stream.ts`).at(-1);
  assert.equal(upstream.url.searchParams.get('ApiKey'), null, 'the token goes in the header, not the URL');
  assert.match(upstream.headers.Authorization, /Token="jf-token-/);
  // The tier's size and frame rate are asked for outright (this was low: 640x360, 30 frames a second), and the video is not passed on.
  assert.deepEqual([upstream.url.searchParams.get('MaxWidth'), upstream.url.searchParams.get('MaxHeight'), upstream.url.searchParams.get('MaxFramerate'), upstream.url.searchParams.get('AllowVideoStreamCopy')], ['640', '360', '30', 'false']);
  assert.equal((await request('/api/library/live/stream?channelId=nope', { cookie })).status, 400);

  // The page leaving lets the tuner go.
  const closes = callsTo('/LiveStreams/Close', 'POST').length;
  assert.equal((await request('/api/playback/usage', { method: 'POST', cookie, body: { playbackId: 'live-play', state: 'stopped', leave: true } })).status, 200);
  const closed = callsTo('/LiveStreams/Close', 'POST');
  assert.equal(closed.length, closes + 1);
  assert.equal(closed.at(-1).url.searchParams.get('liveStreamId'), 'live-stream-1');
});

test('live TV: a stream the server cannot start is a channel that could not be tuned', async () => {
  const cookie = await session();
  jellyfin.streamFails = true;
  try {
    const refused = await request(`/api/library/live/stream?channelId=${LIVE_CHANNEL}&playbackId=live-fails`, { cookie });
    assert.equal(refused.status, 503);
    assert.equal(refused.json.code, 'TUNER_UNAVAILABLE');
  } finally { jellyfin.streamFails = false; }
});

test('live TV: a tuner that cannot be opened is a channel that could not be tuned', async () => {
  const cookie = await session();
  jellyfin.tuneFails = true;
  try {
    const refused = await request(`/api/library/live/stream?channelId=${LIVE_CHANNEL}&playbackId=live-busy`, { cookie });
    assert.equal(refused.status, 503);
    assert.equal(refused.json.code, 'TUNER_UNAVAILABLE');
  } finally { jellyfin.tuneFails = false; }
});

const until = async check => { for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 5)); assert.ok(check()); };

test('live TV: a viewer who leaves while the channel is being tuned leaves no tuner held', async () => {
  const cookie = await session();
  const closes = callsTo('/LiveStreams/Close', 'POST').length, streams = callsTo(`/videos/${DASHED}/stream.ts`).length;
  let tuned, asked = false, response;
  jellyfin.tuning = () => { asked = true; return new Promise(resolve => { tuned = resolve; }); };
  try {
    request(`/api/library/live/stream?channelId=${LIVE_CHANNEL}&playbackId=live-left`, { cookie, onResponse: res => { response = res; } });
    await until(() => asked);
    response.emit('close');
    tuned();
    await until(() => callsTo('/LiveStreams/Close', 'POST').length === closes + 1);
    assert.equal(callsTo(`/videos/${DASHED}/stream.ts`).length, streams, 'and the stream is not asked for');
  } finally { jellyfin.tuning = null; }
});

test('live TV: a new start waits for the last stream to finish closing', async () => {
  const cookie = await session();
  const start = onResponse => request(`/api/library/live/stream?channelId=${LIVE_CHANNEL}&playbackId=live-again`, { cookie, onResponse });
  let response, closed;
  assert.equal((await start(res => { response = res; })).status, 200);
  const closes = callsTo('/LiveStreams/Close', 'POST').length;
  jellyfin.closing = new Promise(resolve => { closed = resolve; });
  try {
    response.emit('close');
    await until(() => callsTo('/LiveStreams/Close', 'POST').length === closes + 1);
    const again = start();
    setTimeout(closed, 20);
    assert.equal((await again).status, 200);
  } finally { jellyfin.closing = null; }
  await request('/api/playback/usage', { method: 'POST', cookie, body: { playbackId: 'live-again', state: 'stopped', leave: true } });
});

test('live TV: a failure to ask is not taken for a server without Live TV', async () => {
  const cookie = await session();
  jellyfin.liveInfoFails = true;
  try { assert.equal((await request('/api/library/live/channels', { cookie })).status, 502, 'so the page offers to try again'); }
  finally { jellyfin.liveInfoFails = false; }
  assert.deepEqual((await request('/api/library/live/available', { cookie })).json, { enabled: true });
});

test('live TV: a server without it says so', async () => {
  const cookie = await session();
  jellyfin.liveTv = false;
  try {
    assert.deepEqual((await request('/api/library/live/channels', { cookie })).json, { enabled: false, channels: [] });
  } finally { jellyfin.liveTv = true; }
});

test('an item lists its subtitle tracks, text ones separately from picture ones', async () => {
  const cookie = await session();
  const listed = await request(`/api/library/subtitles/${MOVIE}`, { cookie });
  assert.equal(listed.status, 200, listed.text);
  assert.deepEqual(listed.json.tracks, [
    { id: '2', label: 'English - SubRip', language: 'eng', kind: 'text', forced: false, default: true },
    { id: '4', label: 'Forced', language: null, kind: 'text', forced: true, default: false },
    { id: '3', label: 'German - PGSSUB', language: 'deu', kind: 'burn', forced: false, default: false },
  ]);
  assert.doesNotMatch(listed.text, /jf-token|api_?key/i);
  assert.equal((await request('/api/library/subtitles/not-an-id', { cookie })).status, 400);
});

test('a text track is fetched from Jellyfin as WebVTT, and only that item\'s own text tracks', async () => {
  const cookie = await session();
  const vtt = await request(`/api/library/subtitle/${MOVIE}/2`, { cookie });
  assert.equal(vtt.status, 200, vtt.text);
  assert.match(vtt.headers['content-type'], /^text\/vtt/);
  assert.match(vtt.text, /^WEBVTT\n\n00:00:01\.000 --> 00:00:02\.000\nHello/);
  const upstream = callsTo(`/Videos/${MOVIE}/${MOVIE}/Subtitles/2/0/Stream.vtt`).at(-1);
  assert.match(upstream.headers.Authorization, /Token="jf-token-/, 'the token goes in the header');
  assert.equal((await request(`/api/library/subtitle/${MOVIE}/3`, { cookie })).status, 404, 'a picture subtitle is not text');
  assert.equal((await request(`/api/library/subtitle/${MOVIE}/9`, { cookie })).status, 404);
  assert.equal((await request(`/api/library/subtitle/${MOVIE}/x`, { cookie })).status, 400);
  assert.equal((await request(`/api/library/subtitle/${MOVIE}/2`)).status, 401);
});

test('a chosen subtitle track is burned into the stream, and without one nothing is', async () => {
  const cookie = await session();
  const started = await request(`/api/start?key=${MOVIE}&quality=low&playbackId=cc-burn&subtitle=3`, { cookie });
  assert.equal(started.status, 200, started.text);
  const info = callsTo(`/Items/${MOVIE}/PlaybackInfo`).at(-1);
  assert.equal(info.url.searchParams.get('subtitleStreamIndex'), '3');
  const master = callsTo(`/videos/${DASHED}/master.m3u8`).at(-1).url.searchParams;
  assert.equal(master.get('SubtitleStreamIndex'), '3');
  assert.equal(master.get('SubtitleMethod'), 'Encode');
  const junk = await request(`/api/start?key=${MOVIE}&quality=low&playbackId=cc-junk&subtitle=3%26x%3D1`, { cookie });
  assert.equal(junk.status, 200, junk.text);
  assert.equal(callsTo(`/Items/${MOVIE}/PlaybackInfo`).at(-1).url.searchParams.get('subtitleStreamIndex'), null);
  assert.equal(callsTo(`/videos/${DASHED}/master.m3u8`).at(-1).url.searchParams.get('SubtitleStreamIndex'), '-1');
});

test('limits group the whole server under one key, and the server is a searchable account', async () => {
  globalThis.__limitKeys.length = 0;
  const cookie = await session();
  const me = await request('/api/auth/me', { cookie });
  assert.deepEqual(me.json.quota, { remainingSeconds: 3600, resetAt: null, breakdown: [] });
  assert.deepEqual(globalThis.__limitKeys, [`jellyfin:${SERVER}`]);
  assert.match(me.json.accountId, /^FSC-/, 'the viewer is shown a public code, not the server ID');
  assert.ok(!me.json.accountId.includes(SERVER));
  assert.equal(globalThis.__sessions.at(-1), 'jellyfin');

  const account = { key: `jellyfin:${SERVER}`, label: 'Home Jellyfin', detail: 'Jellyfin server', source: 'Jellyfin' };
  assert.deepEqual(await globalThis.__accounts.search('home'), [account]);
  assert.deepEqual(await globalThis.__accounts.search(` ${me.json.accountId.toLowerCase().replaceAll('-', ' ')} `), [{ ...account, exact: true }],
    'the code shown to the viewer finds the server, however it is typed');
  assert.deepEqual(await globalThis.__accounts.search('plex'), []);
  assert.deepEqual(await globalThis.__accounts.describe(`jellyfin:${SERVER}`), account);
  assert.equal(await globalThis.__accounts.describe(`jellyfin:${'9'.repeat(32)}`), null);
});

test('the one admin is the Jellyfin user named by both ID and username, whatever their Jellyfin role', async () => {
  // Sam is named in FREESTUFFCRAZY_ADMIN and isn't a Jellyfin administrator.
  jellyfin.administrator = false;
  const cookie = await session();
  assert.equal((await request('/api/admin/auth/status', { cookie })).status, 200);
  assert.equal((await request('/api/auth/me', { cookie })).json.adminAvailable, true);

  // Not the admin: an unnamed Jellyfin administrator, someone else called
  // Sam, and the right user ID under a different name.
  jellyfin.administrator = true;
  try {
    for (const user of [{ Id: KID, Name: 'Kid' }, { Id: KID, Name: 'Sam' }, { Id: USER, Name: 'Samuel' }]) {
      jellyfin.user = user;
      const other = await signIn();
      assert.equal((await request('/api/admin/auth/status', { cookie: other })).status, 403, JSON.stringify(user));
      assert.equal((await request('/api/auth/me', { cookie: other })).json.adminAvailable, false);
    }
  } finally {
    jellyfin.user = { Id: USER, Name: 'Sam' };
    jellyfin.administrator = false;
  }
});

test('two people signed in to one Jellyfin server never see or control each other\'s screens', async () => {
  const sam = await session();
  // A second person on the same server (sign-in is rate limited by now, so their session is made from the first).
  const sealer = createCookieSealer(SECRET);
  const { exp, ...held } = sealer.open('session', decodeURIComponent(sam.split('=')[1]));
  held.creds.jellyfin = { ...held.creds.jellyfin, userId: KID, name: 'Kid', accessToken: 'jf-token-kid' };
  jellyfin.tokenUsers.set('jf-token-kid', { Id: KID, Name: 'Kid' });
  const kid = `freeStuffCrazyPlayerSession=${encodeURIComponent(sealer.seal('session', held, 3600000))}`;
  assert.equal((await request('/api/auth/me', { cookie: kid })).json.title, 'Kid');
  const A = 'sam-screen-front-0001', B = 'sam-screen-rear-00002', C = 'kid-screen-0000003';
  const say = (cookie, screen, label) => request(`/api/library/screens?screen=${screen}`, { method: 'POST', cookie, body: { label, title: '', activity: 'browsing' } });
  assert.equal((await say(sam, A, 'Sam front')).status, 200);
  assert.equal((await say(sam, B, 'Sam rear')).status, 200);
  assert.equal((await say(kid, C, 'Kid phone')).status, 200);

  // Each sees only their own other screens.
  assert.deepEqual((await request(`/api/library/screens?screen=${A}`, { cookie: sam })).json.screens.map(screen => screen.id), [B]);
  assert.deepEqual((await request(`/api/library/screens?screen=${C}`, { cookie: kid })).json.screens, []);

  // Neither can control the other's, even knowing the screen ID.
  const drive = (cookie, screen, target) => request(`/api/library/peer-link?screen=${screen}`, { method: 'POST', cookie, body: { drive: true, target } });
  assert.equal((await drive(kid, C, A)).status, 409);
  assert.equal((await drive(sam, A, C)).status, 409);
  assert.equal((await drive(sam, A, B)).status, 200, 'but a person controls their own');

  // Only the one controlled is told, and the other person sees nothing of it.
  const asked = (cookie, screen) => request(`/api/library/peer-link?screen=${screen}`, { cookie }).then(response => response.json);
  assert.equal((await asked(sam, B)).linked, true);
  assert.deepEqual((await asked(sam, A)).controlling.map(screen => screen.id), [B]);
  assert.deepEqual(await asked(kid, C), { linked: false, controlling: [] });
  // Nor can one let go of the other's.
  await request(`/api/library/peer-link?screen=${C}`, { method: 'POST', cookie: kid, body: { release: true, target: B } });
  assert.equal((await asked(sam, B)).linked, true);

  // A screen that has run short of video is where it is (the one following it holds), and the media server is not
  // told: it only knows playing, paused and stopped.
  assert.equal((await request(`/api/library/progress?screen=${A}`, { method: 'POST', cookie: sam, body: { ratingKey: MOVIE, timeMs: 5000, state: 'playing' } })).status, 200);
  assert.equal((await asked(sam, B)).state, 'playing');
  const before = calls.length;
  assert.equal((await request(`/api/library/progress?screen=${A}`, { method: 'POST', cookie: sam, body: { ratingKey: MOVIE, timeMs: 6000, state: 'buffering' } })).status, 200);
  assert.equal((await asked(sam, B)).state, 'paused', 'the screen following it holds');
  assert.equal(calls.length, before, 'and the media server is told nothing');

  // Signed out, or from another site, none of it works.
  assert.equal((await request(`/api/library/screens?screen=${A}`)).status, 401);
  assert.equal((await request(`/api/library/peer-link?screen=${A}`, { method: 'POST', body: { on: false } })).status, 401);
  const foreign = await new Promise((resolve, reject) => {
    const socket = new Socket();
    socket.encrypted = true;
    const req = new IncomingMessage(socket);
    req.url = `/api/library/peer-link?screen=${B}`; req.method = 'POST';
    const payload = JSON.stringify({ on: false });
    req.headers = { host: 'dash.example', origin: 'https://evil.example', cookie: sam, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) };
    const res = new ServerResponse(req);
    res.write = () => true;
    res.end = () => { resolve(res.statusCode); res.emit('finish'); return res; };
    app.handle(req, res, reject);
    req.push(payload); req.push(null);
  });
  assert.equal(foreign, 403);
  assert.equal((await asked(sam, B)).linked, true, 'still linked');
});

test('a master playlist that lists Trickplay thumbnails still plays, and anything else unknown in it is still refused', async () => {
  const cookie = await session();
  const trickplay = `#EXT-X-IMAGE-STREAM-INF:BANDWIDTH=12345,RESOLUTION=320x180,CODECS="jpeg",URI="Trickplay/320/tiles.m3u8?MediaSourceId=${MOVIE}&ApiKey=jf-token"\n`;
  const quiet = console.error;
  const logged = [];
  console.error = (...args) => { logged.push(args.join(' ')); };
  try {
    jellyfin.extraMasterLines = trickplay;
    const started = await request(`/api/start?key=${MOVIE}&quality=low&playbackId=trickplay-play`, { cookie });
    assert.equal(started.status, 200, started.text);
    assert.doesNotMatch(started.text, /Trickplay|IMAGE-STREAM|jf-token|api_?key/i, 'the thumbnail playlist is left out, with its token');
    assert.match(started.text, /^\/proxy\/videos\/.*main\.m3u8\?/m, 'and the video is still there');

    // Only that tag is dropped: another entry that is not a media path is still refused, and says which.
    jellyfin.extraMasterLines = `#EXT-X-MEDIA:TYPE=SUBTITLES,URI="Subtitles/1/stream.vtt?MediaSourceId=${MOVIE}&ApiKey=jf-token"\n`;
    const refused = await request(`/api/start?key=${MOVIE}&quality=low&playbackId=other-play`, { cookie });
    assert.notEqual(refused.status, 200);
    assert.ok(logged.some(line => /playlist entry refused/.test(line) && /Subtitles\/1\/stream\.vtt/.test(line)), logged.join('\n'));
    assert.ok(!logged.some(line => /jf-token/.test(line)), 'the log never carries the token');
  } finally { console.error = quiet; jellyfin.extraMasterLines = ''; }
});

test('a music library lists artists, albums and tracks, and opens artist to album to track', async () => {
  const cookie = await session();
  const artists = (await request(`/api/library/library/${MUSIC}?view=artists&start=0&size=500`, { cookie })).json;
  assert.equal(artists.total, 1);
  assert.deepEqual([artists.items[0].type, artists.items[0].title, artists.items[0].sortTitle], ['artist', 'The Band', 'band']);
  assert.equal(new URLSearchParams(artists.items[0].thumbnail.split('?')[1]).get('path'), `${ARTIST}/Primary`);
  assert.equal(callsTo('/Artists/AlbumArtists').at(-1).url.searchParams.get('Limit'), '500');

  const albums = (await request(`/api/library/library/${MUSIC}?view=albums`, { cookie })).json;
  assert.deepEqual([albums.items[0].type, albums.items[0].title, albums.items[0].showRatingKey, albums.items[0].showTitle], ['album', 'The Record', ARTIST, 'The Band']);
  assert.equal(callsTo('/Items').at(-1).url.searchParams.get('IncludeItemTypes'), 'MusicAlbum');

  const tracks = (await request(`/api/library/library/${MUSIC}?view=tracks`, { cookie })).json;
  assert.deepEqual([tracks.items[0].type, tracks.items[0].artist, tracks.items[0].album, tracks.items[0].episode, tracks.items[0].season], ['track', 'The Band', 'The Record', 2, 1]);
  // A track shows its album's picture.
  assert.equal(new URLSearchParams(tracks.items[0].thumbnail.split('?')[1]).get('path'), `${ALBUM}/Primary`);

  // An artist's children are its albums, an album's children its tracks, and the artist has every track in one list.
  const kids = (await request(`/api/library/show/${ARTIST}/seasons`, { cookie })).json;
  assert.deepEqual(kids.map(item => [item.type, item.title, item.showTitle]), [['album', 'The Record', 'The Band']]);
  assert.equal((await request(`/api/library/season/${ALBUM}/episodes`, { cookie })).json[0].title, 'The Song');
  assert.equal((await request(`/api/library/show/${ARTIST}/episodes`, { cookie })).json[0].title, 'The Song');

  const details = (await request(`/api/library/item/${TRACK}`, { cookie })).json;
  assert.deepEqual([details.type, details.artist, details.album, details.parentKey, details.grandparentKey], ['track', 'The Band', 'The Record', ALBUM, ARTIST]);
  assert.equal(new URLSearchParams(details.thumbnail.split('?')[1]).get('path'), `${ALBUM}/Primary`);
  // The artist's picture is there to fall back on.
  assert.equal(new URLSearchParams(details.fallbackThumbnail.split('?')[1]).get('path'), `${ARTIST}/Primary`);
  assert.equal((await request(`/api/library/item/${ARTIST}`, { cookie })).json.type, 'artist');

  assert.equal((await request(`/api/library/popular/${ARTIST}`, { cookie })).json[0].title, 'The Song');
  assert.equal((await request(`/api/library/similar/${ARTIST}`, { cookie })).json.sections[0].items[0].title, 'Another Band');
  assert.deepEqual((await request(`/api/library/similar-tracks/${TRACK}`, { cookie })).json.map(item => item.title), ['Next Song']);
});

test('a playlist can hold music and videos together, in order, and skips what it cannot play', async () => {
  const cookie = await session();
  const entries = (await request(`/api/library/playlist/${'2'.repeat(32)}/items`, { cookie })).json;
  assert.deepEqual(entries.map(item => [item.type, item.title, item.episode]), [['track', 'The Song', 1], ['movie', 'Test Movie', undefined], ['episode', 'Pilot', 2]]);
  assert.equal(callsTo(`/Playlists/${'2'.repeat(32)}/Items`).at(-1).url.searchParams.get('Fields'), 'PrimaryImageAspectRatio');
});

test('a track has its lyrics, timed when each line has a start', async () => {
  const cookie = await session();
  assert.deepEqual((await request(`/api/library/lyrics/${TRACK}`, { cookie })).json, { tracks: [{ id: '0', label: 'Lyrics', timed: true }] });
  assert.deepEqual((await request(`/api/library/lyric/${TRACK}/0`, { cookie })).json,
    { timed: true, lines: [{ startMs: 10_000, text: 'First line' }, { startMs: 20_000, text: 'Second line' }] });
});

test('a track plays as sound only, at 48 kHz unless the track\'s own rate is asked for', async () => {
  const cookie = await session();
  const first = await request(`/api/start?key=${TRACK}&playbackId=music-1`, { cookie });
  assert.equal(first.status, 200, first.text);
  assert.match(first.text, /\/proxy\/audio\/[0-9a-f-]+\/hls1\/main\/0\.ts/);
  const info = callsTo(`/Items/${TRACK}/PlaybackInfo`, 'POST').at(-1);
  assert.equal(info.body.DeviceProfile.TranscodingProfiles[0].Type, 'Audio');
  assert.equal(info.body.DeviceProfile.TranscodingProfiles[0].AudioCodec, 'aac');
  assert.equal(info.url.searchParams.get('maxStreamingBitrate'), '256000');
  const master = callsTo(`/audio/${TRACK_DASHED}/main.m3u8`).at(-1).url;
  assert.equal(master.searchParams.get('AudioSampleRate'), '48000');
  assert.equal(master.searchParams.get('AudioBitrate'), '256000');
  assert.equal(master.searchParams.has('SubtitleStreamIndex'), false);

  const own = await request(`/api/start?key=${TRACK}&playbackId=music-2&rate=source`, { cookie });
  assert.equal(own.status, 200, own.text);
  assert.equal(callsTo(`/audio/${TRACK_DASHED}/main.m3u8`).at(-1).url.searchParams.has('AudioSampleRate'), false);
});

test('a film lists its sound tracks, with the server\'s pick and commentary marked', async () => {
  const cookie = await session();
  const listed = await request(`/api/library/audio/${MOVIE}`, { cookie });
  assert.equal(listed.status, 200, listed.text);
  assert.equal(listed.json.defaultId, '1');
  assert.deepEqual(listed.json.tracks.map(track => [track.id, track.language, track.extra, track.default]),
    [['1', 'eng', false, true], ['5', 'jpn', false, false], ['6', 'eng', true, false]]);
  assert.equal((await request(`/api/library/audio/${MOVIE}`)).status, 401);
});

test('a chosen sound track is asked of Jellyfin, and a track the item lacks is ignored', async () => {
  const cookie = await session();
  const started = await request(`/api/start?key=${MOVIE}&quality=low&playbackId=audio-pick&audio=5`, { cookie });
  assert.equal(started.status, 200, started.text);
  assert.equal(callsTo(`/Items/${MOVIE}/PlaybackInfo`).at(-1).url.searchParams.get('audioStreamIndex'), '5');
  assert.equal(callsTo(`/videos/${DASHED}/master.m3u8`).at(-1).url.searchParams.get('AudioStreamIndex'), '5');
  for (const [name, value] of [['audio-none', ''], ['audio-gone', '&audio=9'], ['audio-junk', '&audio=5%26x%3D1']]) {
    const other = await request(`/api/start?key=${MOVIE}&quality=low&playbackId=${name}${value}`, { cookie });
    assert.equal(other.status, 200, other.text);
    assert.equal(callsTo(`/Items/${MOVIE}/PlaybackInfo`).at(-1).url.searchParams.get('audioStreamIndex'), null, name);
    assert.equal(callsTo(`/videos/${DASHED}/master.m3u8`).at(-1).url.searchParams.get('AudioStreamIndex'), null, name);
  }
});

test('signing out everywhere rejects this user’s other cookies', async () => {
  const first = await signIn();
  const second = await signIn();
  assert.equal((await request('/api/auth/logout-everywhere', { method: 'POST', cookie: first })).status, 200);
  assert.equal((await request('/api/library/libraries', { cookie: second })).status, 401);
});
