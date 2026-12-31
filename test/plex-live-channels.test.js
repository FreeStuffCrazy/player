import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlexLibrary, PLEX_LIVE_CHANNEL } from '../plex-library.js';
import { readRecentChannels, recordRecentChannel } from '../public/live-recent.js';

// A Plex server with one DVR, answering as each test says. `names` and `own` are the two places a channel's name can come
// from; null is a server that refuses the request.
function plex(t, { mappings, names = [], own = null, lineups = [{ id: 'lineup://guide/abc#Lineup' }], grid = [] }) {
  const asked = [], real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  t.mock.method(console, 'warn', () => {});
  globalThis.fetch = async (url, options = {}) => {
    const path = new URL(String(url)).pathname;
    asked.push(`${options.method || 'GET'} ${path}`);
    const json = body => new Response(JSON.stringify({ MediaContainer: body }), { headers: { 'Content-Type': 'application/json' } });
    if (path === '/livetv/dvrs') return json({ Dvr: [{ key: '25', epgIdentifier: 'guide:25', Lineup: lineups }] });
    if (path === '/livetv/dvrs/25') return json({ Dvr: [{ key: '25', Device: [{ ChannelMapping: mappings }] }] });
    if (path === '/livetv/epg/channels' && names) return json({ Channel: names });
    if (path === '/guide:25/lineups/dvr/channels' && own) return json({ Channel: own });
    if (path === '/guide:25/grid') return json({ Metadata: grid });
    if (path.endsWith('/tune')) return json({ Metadata: [{ key: '/livetv/sessions/abc', ratingKey: '7' }] });
    return new Response('', { status: 404 });
  };
  return { asked, lib: createPlexLibrary({ plexUrl: 'http://plex.test:32400', token: 'token', clientId: 'client' }) };
}
const listed = async lib => (await lib.liveChannels()).channels.map(channel => [channel.id, channel.number, channel.name]);

test('an antenna\'s channels, numbered 7.1 or 7-2, are listed, have a guide and can be tuned', async t => {
  const { lib, asked } = plex(t, {
    mappings: [{ channelKey: 'k-10', enabled: '1', lineupIdentifier: '10.1' }, { channelKey: 'k-72', enabled: '1', lineupIdentifier: '7-2' }, { channelKey: 'k-71', enabled: '1', lineupIdentifier: '7.1' }],
    names: [{ key: 'k-71', callSign: 'WABC' }, { key: 'k-72', callSign: 'WABC2' }, { key: 'k-10', callSign: 'WXYZ' }],
    grid: [{ title: 'News', Media: [{ channelIdentifier: 'k-71', beginsAt: 10, endsAt: 20 }] }],
  });
  assert.deepEqual((await listed(lib)).map(([id]) => id).sort(), ['25-10.1', '25-7-2', '25-7.1']);
  assert.equal((await lib.liveGuide(['25-7.1'], 0, 60000))['25-7.1'][0].title, 'News');
  assert.equal((await lib.liveTune('25-7.1', 'viewer')).sessionPath, '/livetv/sessions/abc');
  assert.ok(asked.includes('POST /livetv/dvrs/25/channels/k-71/tune'));
});

test('a channel is on whether Plex says so with a string, a number or a boolean', async t => {
  const { lib } = plex(t, {
    mappings: ['1', 1, true, '0', 0, false, undefined].map((enabled, i) => ({ channelKey: `k${i}`, enabled, lineupIdentifier: String(i) })),
    names: [0, 1, 2, 3, 4, 5, 6].map(i => ({ key: `k${i}`, callSign: `C${i}` })),
  });
  assert.deepEqual((await listed(lib)).map(([id]) => id), ['25-0', '25-1', '25-2']);
});

test('with a guide of the owner\'s own (XMLTV), names come from the DVR\'s list, and it is kept', async t => {
  for (const names of [[], null]) {
    const { lib, asked } = plex(t, {
      mappings: [{ channelKey: 'C101.242.example.org', enabled: '1', lineupIdentifier: 'C101.242.example.org', deviceIdentifier: '101' }],
      names, own: [{ id: 'C101.242.example.org', gridKey: 'C101.242.example.org', vcn: '101', title: '101 Some Channel' }],
    });
    assert.deepEqual(await listed(lib), [['25-C101.242.example.org', '101', 'Some Channel']]);
    const before = asked.length;
    await listed(lib);
    assert.equal(asked.length, before);
  }
});

test('a channel nothing names is listed by number, and by the tuner\'s number when the lineup gives none', async t => {
  const { lib } = plex(t, { mappings: [{ channelKey: 'k1', enabled: '1', deviceIdentifier: '5.1' }], lineups: [] });
  assert.deepEqual(await listed(lib), [['25-5.1', '5.1', '']]);
});

test('names that could not be asked for are an error to try again, not an empty list', async t => {
  const { lib } = plex(t, { mappings: [{ channelKey: 'k1', enabled: '1', lineupIdentifier: '5' }], names: null });
  await assert.rejects(lib.liveChannels(), /lineup unavailable/);
});

test('a channel id stays safe to put in a path or a list, and a dotted one is remembered as recently watched', () => {
  for (const bad of ['25-', '25-../x', '25-7/1', '25-7,1', '25-.1', `25-${'1'.repeat(58)}`]) assert.equal(PLEX_LIVE_CHANNEL.test(bad), false, bad);
  const kept = new Map(), storage = { getItem: key => kept.get(key) ?? null, setItem: (key, value) => kept.set(key, value) };
  recordRecentChannel('me', '25-7.1', storage);
  assert.deepEqual(readRecentChannels('me', storage), ['25-7.1']);
});

const SF = 'a'.repeat(24), NY = 'b'.repeat(24), station = digit => digit.repeat(24);

test('stations of two lineups that share a number are two channels, each with its own guide and tuner key', async t => {
  const mappings = [{ channelKey: `${SF}-${station('1')}`, enabled: '1', lineupIdentifier: '002' }, { channelKey: `${NY}-${station('2')}`, enabled: '1', lineupIdentifier: '002' }];
  const names = [{ key: `${SF}-${station('1')}`, callSign: 'WAAA' }, { key: `${NY}-${station('2')}`, callSign: 'WBBB' }];
  const grid = [
    { title: 'Mornings on 2', grandparentTitle: 'Mornings on 2', Media: [{ channelIdentifier: `${SF}-${station('1')}`, beginsAt: 10, endsAt: 20 }] },
    { title: 'Sun Bowl', grandparentTitle: 'College Football', Media: [{ channelIdentifier: `${NY}-${station('2')}`, beginsAt: 10, endsAt: 50 }] },
  ];
  const { lib, asked } = plex(t, { mappings, names, grid });
  const rows = (await lib.liveChannels()).channels;
  assert.deepEqual(rows.map(row => [row.number, row.name]), [['002', 'WAAA'], ['002', 'WBBB']]);
  const [first, second] = rows.map(row => row.id);
  assert.notEqual(first, second);
  assert.ok([first, second].every(id => PLEX_LIVE_CHANNEL.test(id) && id.length <= 64));
  const guide = await lib.liveGuide([first, second], 0, 60000);
  assert.deepEqual(guide[first].map(program => program.title), ['Mornings on 2'], 'and a title is not said twice');
  assert.deepEqual(guide[second].map(program => program.title), ['College Football: Sun Bowl']);
  await lib.liveTune(second, 'viewer');
  assert.deepEqual(asked.filter(line => line.startsWith('POST')), [`POST /livetv/dvrs/25/channels/${NY}-${station('2')}/tune`]);
  const other = plex(t, { mappings: [...mappings].reverse(), names });
  assert.equal((await other.lib.liveChannels()).channels.find(row => row.name === 'WBBB').id, second, 'whatever order Plex lists them in');
});

test('one station under two lineups stays one channel, by its station id or its name', async t => {
  for (const [second, callSign] of [[`${NY}-${station('1')}`, 'ESPNHD'], [`${NY}-${station('3')}`, 'espn']]) {
    const { lib } = plex(t, {
      mappings: [{ channelKey: `${SF}-${station('1')}`, enabled: '1', lineupIdentifier: '038' }, { channelKey: second, enabled: '1', lineupIdentifier: '038' }],
      names: [{ key: `${SF}-${station('1')}`, callSign: 'ESPN' }, { key: second, callSign }],
    });
    assert.deepEqual(await listed(lib), [['25-038', '038', 'ESPN']]);
  }
});
