import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const browse = readFileSync('public/browse.html', 'utf8');
const detail = readFileSync('public/detail.html', 'utf8');

test('only Continue Watching starts a video directly; every other card opens its details first', () => {
  const callers = [...browse.matchAll(/playItem\(/g)].length;
  assert.equal(callers, 2, 'playItem is defined once and called once, from the Continue Watching card');
  assert.match(browse, /Continue Watching always resumes\/plays directly[\s\S]{0,120}playItem\(item\)/);
  const open = browse.slice(browse.indexOf('function openItem('), browse.indexOf('// Dispatch cards by type'));
  assert.match(open, /\/detail\?/);
  assert.doesNotMatch(open, /playItem|canvas2/);
});

test('the details page offers Resume for something in progress and starts it there', () => {
  assert.match(detail, /isResumable\(item\)/);
  assert.match(detail, /' Resume'/);
  assert.match(detail, /playParams\.set\('resume'/);
});

test('an episode\'s details link to its show and its season', async () => {
  assert.match(detail, /idFromKey\(item\.grandparentKey\)/);
  assert.match(detail, /idFromKey\(item\.parentKey\)/);
  assert.match(detail, /`Season \$\{item\.season\}`/);
  const { browseUrlFor, idFromKey } = await import('../public/browse-location.js');
  // Plex gives paths, Jellyfin gives IDs.
  assert.equal(browseUrlFor({ tab: '2', show: idFromKey('/library/metadata/55') }), '/browse?tab=2&show=55');
  assert.equal(browseUrlFor({ tab: '2', show: idFromKey('/library/metadata/55'), season: idFromKey('/library/metadata/56') }), '/browse?tab=2&show=55&season=56');
  assert.equal(browseUrlFor({ tab: '2', show: idFromKey('abc-123') }), '/browse?tab=2&show=abc-123');
});
