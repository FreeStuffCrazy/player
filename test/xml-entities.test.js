import test from 'node:test';
import assert from 'node:assert/strict';
import { decodeXmlEntities } from '../xml-entities.js';

test('the entities Plex uses are decoded', () => {
  assert.equal(decodeXmlEntities('Tom &amp; Jerry &lt;3 &quot;hi&quot; it&#39;s &gt;'), `Tom & Jerry <3 "hi" it's >`);
  assert.equal(decodeXmlEntities('plain'), 'plain');
  assert.equal(decodeXmlEntities(''), '');
});

test('a decoded ampersand does not start another entity', () => {
  assert.equal(decodeXmlEntities('&amp;lt;b&amp;gt;'), '&lt;b&gt;');
  assert.equal(decodeXmlEntities('&amp;amp;'), '&amp;');
  assert.equal(decodeXmlEntities('&amp;#39;'), '&#39;');
});

test('text that only looks like an entity is left alone', () => {
  assert.equal(decodeXmlEntities('&unknown; &ampx; &'), '&unknown; &ampx; &');
});
