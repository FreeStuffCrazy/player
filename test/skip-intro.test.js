import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.SESSION_SECRET ||= 'test-only-secret-with-at-least-32-characters';
const { createPlexLibrary } = await import('../plex-library.js');

const originalFetch = globalThis.fetch;
test.after(() => { globalThis.fetch = originalFetch; });

function libraryWith(metadata) {
  const asked = [];
  globalThis.fetch = async value => {
    const url = new URL(value);
    asked.push(url.pathname + url.search);
    return Response.json({ MediaContainer: { Metadata: [metadata] } });
  };
  return { library: createPlexLibrary({ plexUrl: 'http://plex.example:32400', token: 't', clientId: 'c' }), asked };
}

const EPISODE = { ratingKey: '9', type: 'episode', title: 'Pilot', grandparentTitle: 'Show', parentIndex: 1, index: 1, duration: 1800000 };

test('details ask Plex for its markers and give the intro in milliseconds', async () => {
  const { library, asked } = libraryWith({ ...EPISODE, Marker: [{ type: 'credits', startTimeOffset: 1700000, endTimeOffset: 1800000 }, { type: 'intro', startTimeOffset: 12000, endTimeOffset: 61000 }] });
  const details = await library.itemDetails('9');
  assert.deepEqual(details.intro, { startMs: 12000, endMs: 61000 });
  assert.ok(asked[0].includes('includeMarkers=1'));
});

test('an item with no intro marker, or an unusable one, has no intro', async () => {
  for (const Marker of [undefined, [], [{ type: 'credits', startTimeOffset: 1, endTimeOffset: 2 }], [{ type: 'intro', startTimeOffset: 5000, endTimeOffset: 5000 }], [{ type: 'intro' }]]) {
    const { library } = libraryWith({ ...EPISODE, ...(Marker ? { Marker } : {}) });
    assert.equal('intro' in (await library.itemDetails('9')), false);
  }
});

test('the player shows Skip Intro, styled as Play Next, only while the intro plays, and seeks to its end', () => {
  const page = readFileSync('public/canvas2.html', 'utf8');
  assert.match(page, /<div id="nextActions">[\s\S]*id="skipIntroBtn" hidden/);
  assert.match(page, /#playNextBtn, #skipIntroBtn \{ background: #0878e6;/);
  assert.match(page, /at >= introRange\.start && at < introRange\.end - 1/);
  assert.match(page, /player\.seek\(introRange\.end\)/);
  assert.match(page, /updateNextButton\(\);\s*updateSkipIntro\(\);/);
});

test('details give where the closing credits start, and none when Plex has no such marker', async () => {
  const { library } = libraryWith({ ...EPISODE, Marker: [{ type: 'credits', startTimeOffset: 900000, endTimeOffset: 1000000 }, { type: 'credits', startTimeOffset: 1700000, endTimeOffset: 1800000 }] });
  assert.deepEqual((await library.itemDetails('9')).credits, { startMs: 1700000 });
  const { library: bare } = libraryWith({ ...EPISODE, Marker: [{ type: 'intro', startTimeOffset: 1000, endTimeOffset: 5000 }] });
  assert.equal((await bare.itemDetails('9')).credits, undefined);
});

test('Play Next waits for the credits when the server says where they start', () => {
  const page = readFileSync(new URL('../public/canvas2.html', import.meta.url), 'utf8');
  assert.match(page, /creditsAt = item\.credits\.startMs \/ 1000/);
  assert.match(page, /creditsAt != null \? player\.clock\.currentTime >= creditsAt : player\.clock\.currentTime \/ length >= watchedAt/);
});
