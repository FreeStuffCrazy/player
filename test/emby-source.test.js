import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import express from 'express';

process.env.SESSION_SECRET ||= 'test-only-secret-with-at-least-32-characters';
const { createEmbySource, parseEmbyUrl } = await import('../emby-source.js');
const { sourceProblems } = await import('../sources.js');

const SERVER_ID = 'a'.repeat(32);
const USER_ID = 'b'.repeat(32);
const TOKEN = 'emby-token-never-seen-by-the-browser';
const PLAY = 'c'.repeat(32);
const BASE = 'http://emby.test:8096';
const calls = [];
// Media playlist requests that time out first, as when Emby waits on a drive spinning up.
let coldDriveTimeouts = 0;

// A tiny Emby: just enough of the API the source uses, recording what it was asked.
let liveFails = false;
async function fakeEmby(input, init = {}) {
  const url = new URL(String(input));
  const headers = init.headers || {};
  const call = { method: init.method || 'GET', path: url.pathname, params: url.searchParams, headers, body: init.body ? JSON.parse(init.body) : undefined };
  calls.push(call);
  const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  const authorized = headers['X-Emby-Token'] === TOKEN;
  if (url.pathname === '/System/Info/Public') return json({ Id: SERVER_ID, ServerName: 'Test Emby' });
  if (url.pathname === '/Users/AuthenticateByName') {
    if (call.body.Pw !== 'right') return new Response('', { status: 401 });
    return json({ AccessToken: TOKEN, ServerId: SERVER_ID, User: { Id: USER_ID, Name: 'Sam' } });
  }
  if (url.pathname.startsWith('/Items/') && url.pathname.endsWith('/Images/Primary'))
    return authorized ? new Response('png', { headers: { 'Content-Type': 'image/png' } }) : new Response('', { status: 401 });
  if (!authorized && !url.pathname.startsWith('/videos/')) return new Response('', { status: 401 });
  if (url.pathname === `/Users/${USER_ID}/Views`) return json({ Items: [{ Id: '3', Name: 'Movies', CollectionType: 'movies' }, { Id: '9', Name: 'Music', CollectionType: 'music' }, { Id: '800', Name: 'Playlists', CollectionType: 'playlists' }, { Id: '5', Name: 'Home', CollectionType: 'homevideos' }, { Id: '6', Name: 'Clips', CollectionType: 'musicvideos' }] });
  // A music library: one artist with one album of one track.
  const artist = { Id: 501, Name: 'The Band', SortName: 'band', Type: 'MusicArtist', ImageTags: { Primary: 'x' }, SongCount: 1 };
  const album = { Id: 502, Name: 'The Record', Type: 'MusicAlbum', ProductionYear: 2021, ImageTags: { Primary: 'x' }, AlbumArtist: 'The Band', AlbumArtists: [{ Id: 501, Name: 'The Band' }], ChildCount: 1 };
  const track = { Id: 503, Name: 'The Song', Type: 'Audio', IndexNumber: 2, ParentIndexNumber: 1, Album: 'The Record', AlbumId: 502, AlbumPrimaryImageTag: 'x', Artists: ['The Band'],
    AlbumArtist: 'The Band', AlbumArtists: [{ Id: 501, Name: 'The Band' }], ArtistItems: [{ Id: 501, Name: 'The Band' }], RunTimeTicks: 2_000_000_000, UserData: {}, ImageTags: {} };
  // Emby refuses a field its playlist call does not list.
  if (url.pathname === '/Playlists/700/Items') return url.searchParams.get('Fields') === 'PrimaryImageAspectRatio' ? json({ TotalRecordCount: 3, Items: [track, { Id: 909, Name: 'A Movie', Type: 'Movie', ProductionYear: 2009, RunTimeTicks: 36_000_000_000, ImageTags: { Primary: 'x' }, UserData: {} }, { Id: 910, Name: 'Photo', Type: 'Photo' }] }) : json({}, 400);
  if (url.pathname === '/MusicGenres') return json({ TotalRecordCount: 1, Items: [{ Id: 77, Name: 'Rock', SortName: 'rock' }] });
  if (url.pathname === '/Artists/AlbumArtists') return json({ TotalRecordCount: 1, Items: [artist] });
  if (url.pathname === '/Items/501/Similar') return json({ Items: [{ ...artist, Id: 600, Name: 'Another Band' }] });
  if (url.pathname === '/Items/503/InstantMix') return json({ Items: [track, { ...track, Id: 504, Name: 'Next Song' }] });
  if (url.pathname === `/Users/${USER_ID}/Items/501`) return json(artist);
  if (url.pathname === `/Users/${USER_ID}/Items/502`) return json(album);
  if (url.pathname === `/Users/${USER_ID}/Items/503`) return json(track);
  // The Playlists folder holds a music playlist and a video one (a search for them can also turn up tracks, which are not playlists).
  if (url.pathname === `/Users/${USER_ID}/Items` && url.searchParams.get('ParentId') === '800') return json({ TotalRecordCount: 3, Items: [
    { Id: 700, Name: 'Road trip', Type: 'Playlist', MediaType: 'Audio', ChildCount: 3, ImageTags: {} },
    { Id: 701, Name: 'Movie night', Type: 'Playlist', MediaType: 'Video', ChildCount: 5, ImageTags: {} },
    { Id: 702, Name: 'Stray track', Type: 'Audio', MediaType: 'Audio', ImageTags: {} }] });
  if (url.pathname === `/Users/${USER_ID}/Items` && url.searchParams.get('ParentId') === '9') return json({ TotalRecordCount: 1, Items: [url.searchParams.get('IncludeItemTypes') === 'MusicAlbum' ? album : track] });
  // Tracks are found by who they are credited to and by their album's artist; here only the album's artist names this one.
  if (url.pathname === `/Users/${USER_ID}/Items` && url.searchParams.get('AlbumArtistIds') === '501') return json({ TotalRecordCount: 1, Items: [url.searchParams.get('IncludeItemTypes') === 'Audio' ? track : album] });
  if (url.pathname === `/Users/${USER_ID}/Items` && url.searchParams.get('ArtistIds') === '501') return json({ TotalRecordCount: 0, Items: [] });
  if (url.pathname === `/Users/${USER_ID}/Items` && url.searchParams.get('ParentId') === '502') return json({ TotalRecordCount: 1, Items: [track] });
  if (url.pathname === '/Items/503/PlaybackInfo') return json({ PlaySessionId: PLAY, MediaSources: [{ Id: 'mediasource_503', TranscodingUrl: `/audio/503/main.m3u8?DeviceId=x&PlaySessionId=${PLAY}&api_key=SECRET&AudioBitrate=256000` }] });
  if (url.pathname === '/audio/503/main.m3u8') return new Response(`#EXTM3U\n#EXTINF:3.0,\nhls1/main/0.ts?PlaySessionId=${PLAY}\n`, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
  if (url.pathname === '/audio/503/hls1/main/0.ts') return new Response('SOUND', { headers: { 'Content-Type': 'audio/mp2t' } });
  if (url.pathname === `/Users/${USER_ID}/Items`) {
    return json({ TotalRecordCount: 1, Items: [{ Id: '909', Name: 'A Movie', Type: 'Movie', ProductionYear: 2009, RunTimeTicks: 36_000_000_000, ImageTags: { Primary: 'x' }, UserData: { PlaybackPositionTicks: 600_000_000 } }] });
  }
  if (url.pathname === `/Users/${USER_ID}/Items/909`) {
    return json({
      Id: '909', Name: 'A Movie', Type: 'Movie', RunTimeTicks: 36_000_000_000, UserData: {},
      Chapters: [{ StartPositionTicks: 0, MarkerType: 'Chapter' }, { StartPositionTicks: 120_000_000, MarkerType: 'IntroStart' }, { StartPositionTicks: 900_000_000, MarkerType: 'IntroEnd' }],
      MediaSources: [{ Id: 'mediasource_909', MediaStreams: [
        { Index: 0, Type: 'Video', Codec: 'hevc', Width: 3840, Height: 2160 },
        { Index: 1, Type: 'Audio', Language: 'eng', DisplayTitle: 'English (AC3 5.1)', Codec: 'ac3', Channels: 6, IsDefault: true },
        { Index: 2, Type: 'Audio', Language: 'jpn', DisplayTitle: 'Japanese (AAC stereo)', Codec: 'aac', Channels: 2 },
        { Index: 4, Type: 'Audio', Language: 'eng', Title: 'Commentary', DisplayTitle: 'English (Commentary)', Codec: 'aac', Channels: 2 },
        { Index: 3, Type: 'Subtitle', Language: 'eng', DisplayTitle: 'English (SUBRIP)', IsTextSubtitleStream: true },
        { Index: 5, Type: 'Subtitle', Language: 'fre', DisplayTitle: 'French (PGSSUB)', IsTextSubtitleStream: false },
      ] }],
    });
  }
  if (url.pathname === '/Videos/909/mediasource_909/Subtitles/3/Stream.srt') return new Response('1\n00:01:08,777 --> 00:01:12,155\nBoy meets girl.\n');
  if (url.pathname === '/Items/909/PlaybackInfo') {
    return json({ PlaySessionId: PLAY, MediaSources: [{ Id: 'mediasource_909', TranscodingUrl: `/videos/909/master.m3u8?DeviceId=x&MediaSourceId=mediasource_909&PlaySessionId=${PLAY}&api_key=SECRET&VideoCodec=h264&SubtitleStreamIndex=2&SubtitleMethod=Encode` }] });
  }
  if (url.pathname === '/videos/909/master.m3u8') {
    return new Response(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmain.m3u8?DeviceId=x&PlaySessionId=${PLAY}\n`, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
  }
  if (url.pathname === '/videos/909/main.m3u8' && coldDriveTimeouts > 0) {
    coldDriveTimeouts -= 1;
    throw new DOMException('The operation timed out.', 'TimeoutError');
  }
  if (url.pathname === '/videos/909/main.m3u8') {
    return new Response(`#EXTM3U\n#EXTINF:3.0,\nhls1/main/0.ts?PlaySessionId=${PLAY}\n`, { headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } });
  }
  if (url.pathname === '/videos/909/hls1/main/0.ts') return new Response('SEGMENT', { headers: { 'Content-Type': 'video/mp2t' } });
  if (['/Sessions/Playing', '/Sessions/Playing/Progress', '/Sessions/Playing/Stopped', '/Sessions/Logout', '/Videos/ActiveEncodings', `/Users/${USER_ID}/PlayedItems/909`].includes(url.pathname)) return new Response(null, { status: 204 });
  if (['/LiveTv/Info', '/Items/77/PlaybackInfo'].includes(url.pathname) && liveFails) return json({}, 500);
  if (url.pathname === '/LiveTv/Info') return json({ IsEnabled: true });
  if (url.pathname === '/LiveTv/Channels') return json({ Items: [{ Id: 77, Name: 'KGO', Number: '7', ImageTags: { Primary: 'x' }, CurrentProgram: { Name: 'News', StartDate: '2026-12-22T05:00:00Z', EndDate: '2026-12-22T06:00:00Z' } }] });
  if (url.pathname === '/LiveTv/Programs') return json({ Items: [{ ChannelId: 77, Name: 'News', EpisodeTitle: 'Tonight', Overview: 'The day', StartDate: '2026-12-22T05:00:00Z', EndDate: '2026-12-22T06:00:00Z' }, { ChannelId: 78, Name: 'Other', StartDate: '2026-12-22T05:00:00Z', EndDate: '2026-12-22T06:00:00Z' }] });
  if (url.pathname === '/Items/77/PlaybackInfo') return json({ PlaySessionId: PLAY, MediaSources: [{ Id: 'live_77', LiveStreamId: 'live-stream_1', TranscodingUrl: `/videos/77/stream.ts?DeviceId=x&PlaySessionId=${PLAY}&api_key=SECRET&LiveStreamId=live-stream_1` }] });
  if (url.pathname === '/videos/77/stream.ts') return new Response('TSBYTES', { headers: { 'Content-Type': 'video/mp2t' } });
  if (url.pathname === '/LiveStreams/Close') return new Response(null, { status: 204 });
  return json({}, 404);
}

const collections = new Map();
const store = { collection: name => collections.get(name) ?? collections.set(name, { get: async () => undefined, update: async () => {} }).get(name) };
const pipeUpstream = (upstream, res) => Readable.fromWeb(upstream.body).pipe(res);
const config = { plex: { productName: 'Test Player', videoBitrate: 4000 }, auth: { sessionDays: 1, secureCookies: false } };
const source = await createEmbySource({ config, store, pipeUpstream, env: { EMBY_URL: `${BASE}/`, SESSION_SECRET: process.env.SESSION_SECRET }, fetchImpl: fakeEmby, signedIn: event => signedIn.push(event) });
const signedIn = [];

// A real Express app around the source, the way server.js mounts one.
const app = express();
app.use(express.json());
app.use((req, res, next) => source.auth.loadSession(req, res, next));
source.registerRoutes(app, { rateLimit: () => (_req, _res, next) => next() });
const owned = new Set();
app.get('/api/start', async (req, res) => {
  const state = {};
  try { await source.playback.start(req, res, { itemId: req.query.key, state, stopState: async () => {} }); owned.add(state.active?.sessionId); }
  catch (error) { res.status(500).json({ error: error.message }); }
});
app.get('/proxy/*splat', (req, res) => source.playback.proxy(req, res, { ownsSession: id => owned.has(id) }));
const library = read => async (req, res) => { try { res.json(await read(source.library(req), req)); } catch (error) { res.status(error.message === 'Not authenticated' ? 401 : 502).json({ error: error.message }); } };
app.get('/lib/libraries', library(lib => lib.libraries()));
app.get('/lib/items/:id', library((lib, req) => lib.libraryItems(req.params.id, {})));
app.get('/lib/item/:id', library((lib, req) => lib.itemDetails(req.params.id)));
app.get('/lib/audio/:id', library((lib, req) => lib.audioTracks(req.params.id)));
app.get('/lib/call/:method/:id', library((lib, req) => lib[req.params.method](req.params.id, { view: req.query.view, genre: req.query.genre, start: Number(req.query.start) || undefined, size: Number(req.query.size) || undefined })));
app.get('/lib/playlists', library(lib => lib.playlists()));
app.get('/lib/playlist/:id', library((lib, req) => lib.playlistItems(req.params.id)));
app.get('/lib/tracks/:id', library((lib, req) => lib.subtitleTracks(req.params.id)));
app.get('/lib/text/:id/:track', library(async (lib, req) => ({ text: await lib.subtitleText(req.params.id, req.params.track) })));
app.get('/live/channels', library(lib => lib.liveChannels()));
app.get('/live/guide', library((lib, req) => lib.liveGuide(req.query.ids.split(','), Number(req.query.start), Number(req.query.end))));
let liveState = {};
app.get('/live/stream', async (req, res) => {
  liveState = {};
  try {
    const { upstream } = await source.playback.startLive(req, { channelId: req.query.channelId, state: liveState });
    res.set('Content-Type', 'video/mp2t');
    pipeUpstream(upstream, res);
  } catch (error) { res.status(502).json({ error: error.message, tuner: error.tuner }); }
});
app.post('/live/stop', async (_req, res) => { await source.playback.stop(liveState.active); res.json({ ok: true }); });
app.get('/thumb', (req, res) => source.sendThumbnail(req, res));
app.post('/progress', async (req, res) => { await source.watchState.reportProgress(req, req.body); res.json({ ok: true }); });
app.post('/watched/:id', async (req, res) => { await source.watchState.markWatched(req, req.params.id); res.json({ ok: true }); });
app.post('/stop', async (_req, res) => { await source.playback.stop({ sessionId: PLAY, deviceId: 'dev', accessToken: TOKEN }); res.json({ ok: true }); });
app.post('/logout', (req, res) => { source.auth.clearSession(req, res); res.json({ ok: true }); });
const server = await new Promise(resolve => { const s = createServer(app).listen(0, '127.0.0.1', () => resolve(s)); });
after(() => server.close());
const at = path => `http://127.0.0.1:${server.address().port}${path}`;

let cookie = '';
const send = (path, { method = 'GET', body } = {}) => fetch(at(path), { method, headers: { cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
async function signIn() {
  const response = await send('/api/auth/emby/password', { method: 'POST', body: { username: 'sam', password: 'right' } });
  cookie = (response.headers.getSetCookie?.() ?? []).map(value => value.split(';')[0]).join('; ');
  return response;
}

test('EMBY_URL accepts an http(s) address and rejects anything else without repeating it', () => {
  assert.equal(parseEmbyUrl('http://192.168.1.50:8096/'), 'http://192.168.1.50:8096');
  assert.equal(parseEmbyUrl('https://example.com/emby/'), 'https://example.com/emby');
  for (const bad of ['192.168.1.50:8096', 'ftp://x', 'https://user:secret@emby.example.com', 'https://x.example/?api_key=1', 'https://x.example/#a', '']) {
    assert.throws(() => parseEmbyUrl(bad), error => { assert.match(error.message, /EMBY_URL must be/); assert.ok(!error.message.includes('secret')); return true; }, bad);
  }
});

test('the source meets the source contract, with its own sign-in page', () => {
  assert.deepEqual(sourceProblems(source, { id: 'emby', type: 'emby' }), []);
  assert.equal(source.signInOptions.signInPage, '/emby-sign-in');
  assert.ok(source.auth.isPublicPath('/emby-sign-in') && source.auth.isPublicPath('/api/auth/emby/password'));
  assert.ok(!source.auth.isPublicPath('/api/library/libraries'));
  assert.ok(source.isValidId('909') && !['', 'abc', '9'.repeat(13), '../1', '1 2'].some(source.isValidId));
});

test('a wrong password is refused and a right one signs in without exposing the token', async () => {
  assert.equal((await send('/api/auth/emby/password', { method: 'POST', body: { username: 'sam', password: 'wrong' } })).status, 401);
  assert.equal((await send('/lib/libraries')).status, 401);
  const response = await signIn();
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { authenticated: true });
  assert.ok(!cookie.includes(TOKEN), 'the cookie is sealed');
  const login = calls.find(call => call.path === '/Users/AuthenticateByName' && call.body.Pw === 'right');
  assert.match(login.headers['X-Emby-Authorization'], /^MediaBrowser Client="Test Player", Device="Test Player", DeviceId="[^"]+", Version="1.0"$/);
  assert.deepEqual(signedIn.at(-1), { sourceType: 'emby', userKey: `emby:${SERVER_ID}:${USER_ID}` });
  assert.equal(await source.auth.getSessionAccountKey({ headers: {} }), null);
  assert.equal((await send('/api/auth/emby/password', { method: 'POST', body: { username: '', password: 'x' } })).status, 400);
});

test('libraries and items are shaped like the other sources', async () => {
  assert.deepEqual(await (await send('/lib/libraries')).json(), [{ id: '3', title: 'Movies', type: 'movie' }, { id: '9', title: 'Music', type: 'music', views: [{ id: 'artists', label: 'Artists' }, { id: 'albums', label: 'Albums' }, { id: 'tracks', label: 'Tracks' }, { id: 'genres', label: 'Genres' }] }, { id: '5', title: 'Home', type: 'video' }, { id: '6', title: 'Clips', type: 'video' }]);
  const { total, items } = await (await send('/lib/items/3')).json();
  assert.equal(total, 1);
  assert.deepEqual(items[0], {
    ratingKey: '909', title: 'A Movie', year: 2009, type: 'movie', thumbnail: '/api/library/thumb?path=909%2FPrimary&width=390&height=585',
    duration: 60, durationMs: 3_600_000, viewOffset: 60_000, viewedLeafCount: 0,
  });
  const details = await (await send('/lib/item/909')).json();
  assert.equal(details.videoCodec, 'hevc');
  assert.equal(details.resolution, '3840x2160');
  assert.deepEqual(details.intro, { startMs: 12_000, endMs: 90_000 }, 'Emby marks an intro in the chapters');
  const asked = calls.findLast(call => call.path === `/Users/${USER_ID}/Items`);
  assert.equal(asked.headers['X-Emby-Token'], TOKEN);
  const listed = calls.findLast(call => call.path === `/Users/${USER_ID}/Items` && call.params.get('IncludeItemTypes')?.includes('Series'));
  assert.equal(listed.params.get('IncludeItemTypes'), 'Movie,Series,Video,MusicVideo', 'a home video or a music video is listed too');
});

test('thumbnails are fetched for valid image requests only', async () => {
  const thumb = await send('/thumb?path=909%2FPrimary&width=300&height=450');
  assert.equal(thumb.status, 200);
  assert.match(thumb.headers.get('vary') || '', /\bCookie\b/, 'a kept picture belongs to the session that fetched it');
  assert.equal(calls.findLast(call => call.path === '/Items/909/Images/Primary').headers['X-Emby-Token'], TOKEN);
  for (const bad of ['path=../x%2FPrimary', 'path=909%2FLogo', 'path=909%2FPrimary&width=9999']) assert.equal((await send(`/thumb?${bad}`)).status, 400, bad);
});

test('text subtitles are fetched as SubRip and returned as WebVTT; picture ones are burn tracks', async () => {
  const tracks = await (await send('/lib/tracks/909')).json();
  assert.deepEqual(tracks.map(track => [track.id, track.language, track.kind]), [['3', 'eng', 'text'], ['5', 'fra', 'burn']]);
  const { text } = await (await send('/lib/text/909/3')).json();
  assert.match(text, /^WEBVTT\n\n00:01:08\.777 --> 00:01:12\.155\nBoy meets girl\./);
  assert.equal((await (await send('/lib/text/909/5')).json()).text, null, 'a picture track has no text');
});

test('live TV: channels and guide come from the server, a channel streams as MPEG-TS, and stopping frees the tuner', async () => {
  const channels = await (await send('/live/channels')).json();
  assert.equal(channels.enabled, true);
  assert.deepEqual(channels.channels.map(channel => [channel.id, channel.number, channel.name, channel.now?.title]), [['77', '7', 'KGO', 'News']]);
  assert.match(channels.channels[0].logo, /^\/api\/library\/thumb\?/);
  const guide = await (await send('/live/guide?ids=77&start=1000&end=2000000')).json();
  assert.deepEqual(Object.keys(guide), ['77'], 'only the channels asked for');
  assert.deepEqual(guide['77'].map(program => [program.title, program.description]), [['News: Tonight', 'The day']]);
  assert.equal(calls.findLast(call => call.path === '/LiveTv/Programs').params.get('ChannelIds'), '77');

  const stream = await send('/live/stream?channelId=77&quality=low');
  assert.equal(stream.status, 200);
  assert.equal(await stream.text(), 'TSBYTES');
  const info = calls.findLast(call => call.path === '/Items/77/PlaybackInfo');
  assert.equal(info.params.get('AutoOpenLiveStream'), 'true');
  assert.deepEqual([info.body.DeviceProfile.TranscodingProfiles[0].Container, info.body.DeviceProfile.TranscodingProfiles[0].Protocol], ['ts', 'http'], 'one continuous stream, not segments');
  const upstream = calls.findLast(call => call.path === '/videos/77/stream.ts');
  assert.equal(upstream.params.has('api_key'), false, 'the token goes in the header, not the URL');
  assert.equal(upstream.headers['X-Emby-Token'], TOKEN);
  // The tier's size and frame rate are asked for outright (this was low: 640x360, 30 frames a second), and the video is not passed on.
  assert.deepEqual(['MaxWidth', 'MaxHeight', 'MaxFramerate', 'AllowVideoStreamCopy'].map(name => upstream.params.get(name)), ['640', '360', '30', 'false']);
  assert.equal((await send('/live/stop', { method: 'POST' })).status, 200);
  assert.equal(calls.findLast(call => call.path === '/LiveStreams/Close').params.get('LiveStreamId'), 'live-stream_1');
  assert.equal((await send('/live/stream?channelId=nope')).status, 502);
});

test('live TV: a server error is a failure to tune, not a server without Live TV', async () => {
  liveFails = true;
  try {
    assert.equal((await send('/live/channels')).status, 502);
    assert.equal((await (await send('/live/stream?channelId=77')).json()).tuner, true);
  } finally { liveFails = false; }
});

test('a stream asks for no subtitles, never exposes the token, and goes through the proxy', async () => {
  const response = await send('/api/start?key=909&quality=medium');
  assert.equal(response.status, 200);
  const playlist = await response.text();
  assert.ok(!playlist.includes(TOKEN) && !playlist.includes('SECRET') && !/api_?key/i.test(playlist));
  assert.match(playlist, /^\/proxy\/videos\/909\/main\.m3u8\?.*PlaySessionId=c{32}/m);
  const info = calls.findLast(call => call.path === '/Items/909/PlaybackInfo');
  assert.equal(info.params.get('SubtitleStreamIndex'), '-1', 'tells Emby not to pick a default track');
  assert.equal(info.params.get('EnableDirectPlay'), 'false');
  assert.equal(info.body.DeviceProfile.TranscodingProfiles[0].Container, 'ts');
  const master = calls.findLast(call => call.path === '/videos/909/master.m3u8');
  assert.equal(master.headers['X-Emby-Token'], TOKEN);
  assert.ok(!master.params.has('SubtitleStreamIndex') && !master.params.has('SubtitleMethod') && !master.params.has('api_key'),
    'Emby burns subtitles in whenever the playlist names an index, even -1');
  assert.equal(master.params.get('VideoBitrate'), '1000000');

  const variant = playlist.split('\n').find(line => line.startsWith('/proxy/'));
  coldDriveTimeouts = 1;
  const slow = await send(variant);
  assert.equal(slow.status, 503, 'Emby not answering in time is retried, not failed');
  assert.equal(slow.headers.get('retry-after'), '1');
  const media = await (await send(variant)).text();
  const segment = media.split('\n').find(line => line.startsWith('/proxy/'));
  assert.equal(segment.split('?')[0], '/proxy/videos/909/hls1/main/0.ts');
  const piece = await send(segment);
  assert.equal(piece.status, 200);
  assert.equal(await piece.text(), 'SEGMENT');
});

test('a picture subtitle chosen by the viewer is drawn in by Emby', async () => {
  await send('/api/start?key=909&subtitle=5');
  assert.equal(calls.findLast(call => call.path === '/Items/909/PlaybackInfo').params.get('SubtitleStreamIndex'), '5');
  const master = calls.findLast(call => call.path === '/videos/909/master.m3u8');
  assert.equal(master.params.get('SubtitleStreamIndex'), '5');
  assert.equal(master.params.get('SubtitleMethod'), 'Encode');
});

test('the proxy only serves this viewer\'s own streams and known media paths', async () => {
  owned.add(PLAY);
  for (const path of [
    '/proxy/videos/909/hls1/main/0.ts?PlaySessionId=' + 'd'.repeat(32),           // not this viewer's session
    '/proxy/videos/909/hls1/main/0.ts',                                              // no session
    `/proxy/Users/${USER_ID}/Items?PlaySessionId=${PLAY}`,                            // not a media path
    `/proxy/videos/909/hls1/main/..%2F..%2Fx.ts?PlaySessionId=${PLAY}`,               // encoded traversal
    `/proxy/videos/909/hls1/main/%2e%2e/%2e%2e/x.ts?PlaySessionId=${PLAY}`,           // dots written as escapes
    `/proxy/videos/909/hls1/main/%252e%252e%252f0.ts?PlaySessionId=${PLAY}`,          // escaped twice
    `/proxy/videos%5C909/hls1/main/0.ts?PlaySessionId=${PLAY}`,                       // a backslash
    `/proxy/videos/909/hls1/main/0.ts?PlaySessionId=${PLAY}&api_key=stolen`,          // a key from the browser
  ]) assert.equal((await send(path)).status, 403, path);
  const before = calls.length;
  cookie = '';
  assert.equal((await send(`/proxy/videos/909/hls1/main/0.ts?PlaySessionId=${PLAY}`)).status, 401);
  assert.equal(calls.length, before, 'nothing reached Emby without a session');
  await signIn();
});

test('progress carries the play session Emby needs; watched, stop and sign-out reach Emby', async () => {
  await send('/api/start?key=909');
  await send('/progress', { method: 'POST', body: { itemId: '909', timeMs: 600000, state: 'playing' } });
  let progress = calls.findLast(call => call.path === '/Sessions/Playing/Progress');
  assert.equal(progress.body.PlaySessionId, PLAY);
  assert.equal(progress.body.MediaSourceId, 'mediasource_909');
  assert.equal(progress.body.PositionTicks, 6_000_000_000);
  await send('/progress', { method: 'POST', body: { itemId: '909', timeMs: 660000, state: 'stopped' } });
  assert.equal(calls.findLast(call => call.path === '/Sessions/Playing/Stopped').body.PlaySessionId, PLAY);
  // No remembered stream (for example after a restart): still a play session ID, so Emby accepts it.
  await send('/progress', { method: 'POST', body: { itemId: '910', timeMs: 1000, state: 'playing' } });
  progress = calls.findLast(call => call.path === '/Sessions/Playing/Progress');
  assert.match(progress.body.PlaySessionId, /^[0-9a-f]{32}$/);

  await send('/watched/909', { method: 'POST' });
  assert.equal(calls.findLast(call => call.path === `/Users/${USER_ID}/PlayedItems/909`).method, 'POST');
  await send('/stop', { method: 'POST' });
  const stop = calls.findLast(call => call.path === '/Videos/ActiveEncodings');
  assert.equal(stop.method, 'DELETE');
  assert.equal(stop.params.get('PlaySessionId'), PLAY);
  await send('/logout', { method: 'POST' });
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.some(call => call.path === '/Sessions/Logout'), 'the token is revoked at Emby');
});

test('a music library lists artists, albums and tracks, and opens artist to album to track', async () => {
  const get = async path => (await send(path)).json();
  const artists = await get('/lib/call/libraryItems/9?view=artists&start=0&size=500');
  assert.deepEqual([artists.total, artists.items[0].type, artists.items[0].title, artists.items[0].ratingKey], [1, 'artist', 'The Band', '501']);
  assert.equal(calls.findLast(call => call.path === '/Artists/AlbumArtists').params.get('Limit'), '500');
  const albums = await get('/lib/call/libraryItems/9?view=albums');
  assert.deepEqual([albums.items[0].type, albums.items[0].showRatingKey, albums.items[0].showTitle], ['album', '501', 'The Band']);
  const genres = await get('/lib/call/libraryItems/9?view=genres');
  assert.deepEqual([genres.total, genres.items[0].type, genres.items[0].title, genres.items[0].ratingKey], [1, 'genre', 'Rock', '77']);
  await get('/lib/call/libraryItems/9?view=albums&genre=77');
  assert.equal(calls.findLast(call => call.path === `/Users/${USER_ID}/Items` && call.params.get('GenreIds') === '77' && call.params.get('IncludeItemTypes') === 'MusicAlbum').params.get('GenreIds'), '77');
  assert.equal(calls.findLast(call => call.path === '/Artists/AlbumArtists' && call.params.get('GenreIds') === '77').params.get('GenreIds'), '77', 'a genre tagged on the artist alone is found too');
  assert.equal(calls.findLast(call => call.params.get('AlbumArtistIds') === '501').params.get('IncludeItemTypes'), 'MusicAlbum', 'the albums of those artists');
  const genreTracks = await get('/lib/call/libraryItems/9?view=tracks&genre=77');
  assert.equal(genreTracks.items[0]?.type, 'track', 'the tracks of a genre are found through its albums');
  assert.equal(calls.findLast(call => call.params.get('IncludeItemTypes') === 'Audio').params.get('AlbumIds'), '502');
  const tracks = await get('/lib/call/libraryItems/9?view=tracks');
  assert.deepEqual([tracks.items[0].type, tracks.items[0].artist, tracks.items[0].album, tracks.items[0].episode], ['track', 'The Band', 'The Record', 2]);
  assert.equal(new URLSearchParams(tracks.items[0].thumbnail.split('?')[1]).get('path'), '502/Primary', 'a track shows its album\'s picture');

  assert.deepEqual((await get('/lib/call/showSeasons/501')).map(item => [item.type, item.title, item.showTitle]), [['album', 'The Record', 'The Band']]);
  assert.equal((await get('/lib/call/seasonEpisodes/502'))[0].title, 'The Song');
  assert.equal((await get('/lib/call/showEpisodes/501'))[0].title, 'The Song');
  const details = await get('/lib/item/503');
  assert.deepEqual([details.type, details.artist, details.album, details.parentKey, details.grandparentKey], ['track', 'The Band', 'The Record', '502', '501']);
  assert.equal(new URLSearchParams(details.fallbackThumbnail.split('?')[1]).get('path'), '501/Primary', 'the artist\'s picture is there to fall back on');
  assert.equal((await get('/lib/call/popularTracks/501'))[0].title, 'The Song');
  assert.equal((await get('/lib/call/similarArtists/501'))[0].items[0].title, 'Another Band');
  assert.deepEqual((await get('/lib/call/similarTracks/503')).map(item => item.title), ['Next Song']);
});

test('a track plays as sound only, at 48 kHz unless the track\'s own rate is asked for', async () => {
  const response = await send('/api/start?key=503');
  assert.equal(response.status, 200, await response.clone().text());
  assert.match(await response.text(), /\/proxy\/audio\/503\/hls1\/main\/0\.ts/);
  const info = calls.findLast(call => call.path === '/Items/503/PlaybackInfo');
  assert.equal(info.body.DeviceProfile.TranscodingProfiles[0].Type, 'Audio');
  assert.equal(info.params.get('MaxStreamingBitrate'), '256000');
  const master = calls.findLast(call => call.path === '/audio/503/main.m3u8');
  assert.equal(master.params.get('AudioSampleRate'), '48000');
  assert.equal(master.params.has('SubtitleStreamIndex'), false);
  assert.equal((await send('/api/start?key=503&rate=source')).status, 200);
  assert.equal(calls.findLast(call => call.path === '/audio/503/main.m3u8').params.has('AudioSampleRate'), false);
});

test('playlists are listed whatever they hold, and a stray track is not one', async () => {
  const lists = await (await send('/lib/playlists')).json();
  assert.deepEqual(lists.map(list => [list.ratingKey, list.title, list.leafCount]), [['700', 'Road trip', 3], ['701', 'Movie night', 5]]);
});

test('a playlist can hold music and videos together, in order, and skips what it cannot play', async () => {
  const tracks = await (await send('/lib/playlist/700')).json();
  assert.deepEqual(tracks.map(item => [item.type, item.ratingKey, item.title, item.episode]), [['track', '503', 'The Song', 1], ['movie', '909', 'A Movie', undefined]]);
});

test('a film lists its sound tracks, and a chosen one is asked of Emby', async () => {
  const listed = await (await send('/lib/audio/909')).json();
  assert.equal(listed.defaultId, '1');
  assert.deepEqual(listed.tracks.map(track => [track.id, track.language, track.extra, track.channels]), [['1', 'eng', false, 6], ['2', 'jpn', false, 2], ['4', 'eng', true, 2]]);
  await send('/api/start?key=909&audio=2');
  assert.equal(calls.findLast(call => call.path === '/Items/909/PlaybackInfo').params.get('AudioStreamIndex'), '2');
  assert.equal(calls.findLast(call => call.path === '/videos/909/master.m3u8').params.get('AudioStreamIndex'), '2');
  await send('/api/start?key=909&audio=9');
  assert.equal(calls.findLast(call => call.path === '/Items/909/PlaybackInfo').params.has('AudioStreamIndex'), false, 'a track the item lacks is ignored');
  await send('/api/start?key=909');
  assert.equal(calls.findLast(call => call.path === '/videos/909/master.m3u8').params.has('AudioStreamIndex'), false);
});

test('a library of films is asked for a page at a time, in a fixed order, without the summaries', async () => {
  const asked = () => calls.filter(call => call.path === `/Users/${USER_ID}/Items`).at(-1).params;
  const timeout = AbortSignal.timeout;
  const waits = [];
  AbortSignal.timeout = ms => { waits.push(ms); return timeout.call(AbortSignal, ms); };
  try { assert.equal((await send('/lib/call/libraryItems/77?start=1000&size=1000')).status, 200); } finally { AbortSignal.timeout = timeout; }
  assert.ok(waits.includes(30000), 'a list is given longer than other requests');
  assert.equal(asked().get('StartIndex'), '1000');
  assert.equal(asked().get('Limit'), '1000');
  assert.doesNotMatch(asked().get('Fields'), /Overview|Genres/);
  assert.equal((await send('/lib/call/libraryItems/77?size=1000')).status, 200);
  assert.equal(asked().get('StartIndex'), '0');
  assert.equal((await send('/lib/items/77')).status, 200);
  assert.equal(asked().get('Limit'), null, 'everything, when no page is asked for');
});
