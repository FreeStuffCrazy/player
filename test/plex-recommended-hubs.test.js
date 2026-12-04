import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.SESSION_SECRET ||= 'test-only-secret-with-at-least-32-characters';
const { createPlexLibrary } = await import('../plex-library.js');

const MOVIE = { ratingKey: '10', type: 'movie', title: 'A Film', year: 2020, thumb: '/library/metadata/10/thumb/1' };
const SHOW = { ratingKey: '20', type: 'show', title: 'A Show', thumb: '/library/metadata/20/thumb/1', leafCount: 8, viewedLeafCount: 2 };
// What Plex answers for a library's Recommended page: its own rows and promoted collections, in its order.
const hubs = { MediaContainer: { Hub: [
  { hubIdentifier: 'movie.inprogress.1', title: 'Continue Watching', Metadata: [{ ...MOVIE, viewOffset: 60000 }] },
  { hubIdentifier: 'custom.collection.1.500.500', title: 'Holiday Movies', Metadata: [MOVIE] },
  { hubIdentifier: 'movie.recentlyadded.1', title: 'Recently Added Movies', Metadata: [MOVIE, { ...MOVIE, ratingKey: '11', title: 'Another' }] },
  { hubIdentifier: 'movie.by.actor.or.director.1.9', title: 'Top Movies with Nobody' },
  { hubIdentifier: 'tv.startwatching.1', title: 'Start Watching', Metadata: [SHOW] },
] } };

const originalFetch = globalThis.fetch;
const asked = [];
globalThis.fetch = async value => {
  const url = new URL(value);
  asked.push(url.pathname + url.search);
  return url.pathname === '/hubs/sections/1' ? Response.json(hubs) : new Response('{}', { status: 404 });
};
test.after(() => { globalThis.fetch = originalFetch; });
const library = createPlexLibrary({ plexUrl: 'http://plex.example:32400', token: 't', clientId: 'c' });

test('a library\'s rows are the ones Plex recommends, in its order, without Continue Watching or empty rows', async () => {
  const rows = await library.recommendedHubs('1');
  assert.deepEqual(rows.map(r => [r.id, r.title, r.items.length]), [
    ['custom.collection.1.500.500', 'Holiday Movies', 1],
    ['movie.recentlyadded.1', 'Recently Added Movies', 2],
    ['tv.startwatching.1', 'Start Watching', 1],
  ]);
  assert.equal(rows[0].items[0].ratingKey, '10');
  assert.equal(rows[0].items[0].type, 'movie');
  assert.equal(rows[2].items[0].leafCount, 8, 'items are the same cards Recently Added shows');
  assert.ok(asked.some(path => path.startsWith('/hubs/sections/1?') && path.includes('includeMeta=1')));
});

const html = readFileSync(new URL('../public/browse.html', import.meta.url), 'utf8');

test('the library page asks for Plex\'s rows first and keeps Recently Added for servers without them', () => {
  const load = html.slice(html.indexOf('async function loadRecentlyAdded'), html.indexOf('function renderHubRows'));
  assert.ok(load.indexOf('/hubs`') > 0 && load.indexOf('/hubs`') < load.indexOf('/recentlyadded`'), 'rows first, then Recently Added');
  assert.match(load, /hubs\.length\)[\s\S]*renderHubRows\(hubs\)/);
  assert.match(html, /<div id="hubSections"/);
  // Every screen that hides Recently Added hides the rows with it.
  assert.match(html, /function showRecentSection\(show\) \{[\s\S]*?hubSectionsEl\.style\.display/);
});

test('the letter bar starts below the header and the tabs, not at a fixed height', () => {
  assert.match(html, /function placeLetterBar\(\)[\s\S]*?getBoundingClientRect\(\)\.bottom/);
  assert.match(html, /\.pageHeader'\), document\.querySelector\('\.toolbar'\)/);
  assert.match(html, /addEventListener\('scroll', placeLetterBar/);
});

test('carousels share one resize listener, so rebuilt rows are not kept alive', () => {
  const setup = html.slice(html.indexOf('const carouselRows'), html.indexOf('setupCarousel(continueRow)'));
  assert.equal((setup.match(/addEventListener\('resize'/g) || []).length, 1, 'one resize listener for every carousel');
  assert.match(setup, /isConnected[\s\S]*carouselRows\.delete/);
});

test('with the letter bar showing, the rows above the grid keep clear of it like the grid does', () => {
  assert.match(html, /body\.hasLetterBar #continueSection, body\.hasLetterBar #recentSection, body\.hasLetterBar #hubSections \{ padding-right: 40px; \}/);
});

test('the carousels\' arrows are refreshed when the letter bar changes how wide their rows are', () => {
  assert.match(html, /function setLetterBarClass\(show\) \{[\s\S]*?refreshCarousels\(\);/);
  // The class is only ever changed through that function.
  assert.equal((html.match(/classList\.(toggle|remove|add)\('hasLetterBar'/g) || []).length, 1);
});
