import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { askedAudioTrack, audioTracksOfSource, defaultAudioTrack, describeAudioTrack } from '../audio-tracks.js';
import { pickAudio, readAudioLanguage, writeAudioLanguage } from '../public/audio-preference.js';

const track = (id, fields = {}) => describeAudioTrack({ id, label: `Track ${id}`, language: 'eng', ...fields });

test('a track is described without where it is stored, and commentary or description tracks are marked', () => {
  const described = describeAudioTrack({ id: 5, label: 'French - AC3 - 5.1', language: 'fre', codec: 'AC3', channels: 6, isDefault: true });
  assert.deepEqual(described, { id: '5', label: 'French - AC3 - 5.1', language: 'fra', codec: 'ac3', channels: 6, default: true, extra: false });
  assert.equal(track(1, { title: "Director's Commentary" }).extra, true);
  assert.equal(track(2, { label: 'English - Audio Description' }).extra, true);
  assert.equal(track(3, { label: 'English - Dolby Digital' }).extra, false);
  assert.equal(describeAudioTrack({ id: 1 }).label, 'Audio');
  assert.equal(describeAudioTrack({ id: 1, label: 'x\u0000y' }).label, 'x y');
});

test('playback starts on the server\'s pick, unless that is commentary and an ordinary track exists', () => {
  const tracks = [track(1, { title: 'Commentary' }), track(2), track(3, { language: 'jpn' })];
  assert.equal(defaultAudioTrack(tracks, '3'), '3');
  assert.equal(defaultAudioTrack(tracks, '1'), '2', 'commentary is not the way in');
  assert.equal(defaultAudioTrack([track(1, { title: 'Commentary' })], '1'), '1', 'the only track is still the one');
  assert.equal(defaultAudioTrack([], '1'), null);
  assert.equal(defaultAudioTrack([track(4, { isDefault: true }), track(5)], null), '4');
});

test('only a track the item has can be asked for', () => {
  const tracks = [track(1), track(5)];
  assert.equal(askedAudioTrack(tracks, '5'), '5');
  assert.equal(askedAudioTrack(tracks, '9'), null);
  assert.equal(askedAudioTrack(tracks, '5&x=1'), null);
  assert.equal(askedAudioTrack(tracks, undefined), null);
  assert.equal(askedAudioTrack(tracks, ['5']), null);
});

test('a Jellyfin or Emby source\'s audio streams, and the default that follows the user\'s own settings', () => {
  const source = { DefaultAudioStreamIndex: 2, MediaStreams: [
    { Type: 'Video', Index: 0 },
    { Type: 'Audio', Index: 1, Language: 'eng', DisplayTitle: 'English', IsDefault: true },
    { Type: 'Audio', Index: 2, Language: 'jpn', DisplayTitle: 'Japanese' },
    { Type: 'Subtitle', Index: 3, Language: 'eng' }] };
  const { tracks, defaultId } = audioTracksOfSource(source);
  assert.deepEqual(tracks.map(item => item.id), ['1', '2']);
  assert.equal(defaultId, '2');
  assert.equal(audioTracksOfSource({ MediaStreams: source.MediaStreams }).defaultId, '1', 'the file\'s own default when the server names none');
  assert.deepEqual(audioTracksOfSource(undefined), { tracks: [], defaultId: null });
});

test('the page starts on the track asked for, else one in the language last chosen, else the server\'s', () => {
  const tracks = [track(1), track(2, { language: 'jpn' }), track(3, { language: 'jpn', title: 'Commentary' })];
  assert.equal(pickAudio(tracks, { asked: '2', language: 'eng', defaultId: '1' }), '2', 'the address wins');
  assert.equal(pickAudio(tracks, { language: 'jpn', defaultId: '1' }), '2', 'a language is never matched to commentary');
  assert.equal(pickAudio(tracks, { language: 'deu', defaultId: '1' }), '1');
  assert.equal(pickAudio(tracks, { defaultId: '9' }), '1', 'a default the item lacks falls back to the first');
  assert.equal(pickAudio([], { defaultId: '1' }), null);
});

test('the language chosen is remembered on this device, and only a real code', () => {
  const store = new Map();
  const storage = { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  assert.equal(readAudioLanguage(storage), null);
  writeAudioLanguage('jpn', storage);
  assert.equal(readAudioLanguage(storage), 'jpn');
  writeAudioLanguage('<script>', storage);
  writeAudioLanguage(null, storage);
  assert.equal(readAudioLanguage(storage), 'jpn');
  assert.equal(readAudioLanguage({ getItem: () => { throw new Error('blocked'); } }), null);
});

test('the player page has an Audio menu that restarts at the same spot and keeps the captions, and retries slow captions', () => {
  const page = readFileSync(new URL('../public/canvas2.html', import.meta.url), 'utf8');
  assert.match(page, /id="audioBtn"[^>]*hidden/);
  assert.match(page, /\/api\/library\/audio\//);
  assert.match(page, /if \(startAudio\) startParams\.set\('audio', startAudio\)/);
  assert.match(page, /next\.searchParams\.set\('audio', track\.id\)[\s\S]*?next\.searchParams\.set\('resume'/);
  assert.match(page, /if \(burnedCaption\) next\.searchParams\.set\('subtitle'[\s\S]*?else if \(activeCaption\) next\.searchParams\.set\('cc'/);
  assert.match(page, /response\.status !== 503/);
  assert.match(page, /Preparing captions/);
  assert.match(readFileSync(new URL('../server.js', import.meta.url), 'utf8'), /'Retry-After': '5'/);
});

test('storage the browser blocks does not stop the language being read or written', () => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
  try {
    assert.equal(readAudioLanguage(), null);
    assert.doesNotThrow(() => writeAudioLanguage('fr'));
  } finally {
    if (had) Object.defineProperty(globalThis, 'localStorage', had); else delete globalThis.localStorage;
  }
});
