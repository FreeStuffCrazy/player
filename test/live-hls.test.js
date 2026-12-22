import test from 'node:test';
import assert from 'node:assert/strict';
import { followLiveHls, parsePlaylist, primeLiveStream } from '../live-hls.js';

const BASE = 'https://plex.test/livetv/sessions/s1/op/index.m3u8';
const playlist = (first, count, extra = '') => `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:${first}\n${Array.from({ length: count }, (_, i) => `#EXTINF:2.0,\nseg${first + i}.ts`).join('\n')}\n${extra}`;
const bytes = text => new TextEncoder().encode(text);
async function readAll(stream, limit) {
  const reader = stream.getReader();
  let text = '';
  for (let chunks = 0; chunks < limit; chunks++) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  await reader.cancel();
  return text;
}

test('a playlist is read into numbered segments, and a master playlist names the one to follow', () => {
  const parsed = parsePlaylist(playlist(7, 3, '#EXT-X-ENDLIST'), BASE);
  assert.deepEqual(parsed.segments.map(segment => [segment.seq, segment.url]), [[7, 'https://plex.test/livetv/sessions/s1/op/seg7.ts'], [8, 'https://plex.test/livetv/sessions/s1/op/seg8.ts'], [9, 'https://plex.test/livetv/sessions/s1/op/seg9.ts']]);
  assert.equal(parsed.ended, true);
  assert.equal(parsed.targetMs, 2000);
  assert.equal(parsePlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nmedia.m3u8\n', BASE).variant, 'https://plex.test/livetv/sessions/s1/op/media.m3u8');
});

test('the stream starts near the live edge, follows new segments once each, and ends with the playlist', async () => {
  const served = [];
  let polls = 0;
  const fetchImpl = async (url, options) => {
    assert.equal(options.headers['X-Plex-Token'], 'secret', 'the credential goes in a header');
    if (url.endsWith('index.m3u8')) {
      polls += 1;
      return new Response(polls === 1 ? playlist(10, 5) : polls === 2 ? playlist(12, 5) : playlist(14, 4, '#EXT-X-ENDLIST'));
    }
    served.push(url.split('/').pop());
    return new Response(bytes(url.split('/').pop().replace('.ts', '') + ';'));
  };
  const text = await readAll(followLiveHls({ playlistUrl: BASE, fetchImpl, headers: { 'X-Plex-Token': 'secret' }, pollMs: 1 }), 50);
  assert.deepEqual(served, ['seg13.ts', 'seg14.ts', 'seg15.ts', 'seg16.ts', 'seg17.ts'], 'the last two at first, then each new one once');
  assert.equal(text, 'seg13;seg14;seg15;seg16;seg17;');
});

test('an address outside what is allowed is never fetched, and a playlist that keeps failing ends the stream', async () => {
  const fetched = [];
  const refused = followLiveHls({ playlistUrl: BASE, fetchImpl: async url => { fetched.push(url); return new Response(playlist(1, 1).replace('seg1.ts', 'https://elsewhere.test/x.ts')); }, isAllowed: url => url.startsWith('https://plex.test/'), pollMs: 1 });
  await assert.rejects(readAll(refused, 5), /Unexpected live stream address/);
  assert.ok(!fetched.includes('https://elsewhere.test/x.ts'));
  const failing = followLiveHls({ playlistUrl: BASE, fetchImpl: async () => new Response('', { status: 404 }), pollMs: 1 });
  await assert.rejects(readAll(failing, 5), /Live stream 404/);
});

test('cancelling the stream stops it from fetching more', async () => {
  let segmentFetches = 0;
  const fetchImpl = async url => { if (url.endsWith('index.m3u8')) return new Response(playlist(1, 6)); segmentFetches += 1; return new Response(bytes('x')); };
  const stream = followLiveHls({ playlistUrl: BASE, fetchImpl, pollMs: 1 });
  const reader = stream.getReader();
  await reader.read();
  await reader.cancel();
  const after = segmentFetches;
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(segmentFetches, after);
});

test('a stream that cannot begin fails before anything is handed on, and one that can has its first data kept', async () => {
  const failing = followLiveHls({ playlistUrl: BASE, fetchImpl: async () => new Response('', { status: 500 }), pollMs: 1 });
  await assert.rejects(primeLiveStream(failing), /Live stream 500/);
  const fetchImpl = async url => (url.endsWith('index.m3u8') ? new Response(playlist(1, 2, '#EXT-X-ENDLIST')) : new Response(bytes(url.split('/').pop() + ';')));
  const primed = await primeLiveStream(followLiveHls({ playlistUrl: BASE, fetchImpl, pollMs: 1 }));
  assert.equal(await readAll(primed, 10), 'seg1.ts;seg2.ts;');
});

test('a playlist that is not there yet is waited for while the stream is starting, but not once it is running', async () => {
  let asked = 0;
  const fetchImpl = async url => {
    if (url.endsWith('index.m3u8')) { asked += 1; return asked <= 8 ? new Response('', { status: 404 }) : new Response(playlist(1, 1, '#EXT-X-ENDLIST')); }
    return new Response(bytes('data'));
  };
  assert.equal(await readAll(followLiveHls({ playlistUrl: BASE, fetchImpl, pollMs: 1, startupMs: 60000 }), 10), 'data', 'eight 404s are waited out');
  asked = 0;
  await assert.rejects(readAll(followLiveHls({ playlistUrl: BASE, fetchImpl, pollMs: 1, startupMs: 0 }), 10), /Live stream 404/, 'with no start-up allowance they end it');
});
