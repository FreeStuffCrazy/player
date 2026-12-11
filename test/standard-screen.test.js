import test from 'node:test';
import assert from 'node:assert/strict';
import { withScreen } from '../public/engine/standard-player.js';

const env = { playerScreenId: 'front-screen-0001', location: { origin: 'https://player.test' } };

test('Standard playback puts its screen in the start address', () => {
  assert.equal(withScreen('/api/start?key=1&playbackId=a', env), '/api/start?key=1&playbackId=a&screen=front-screen-0001');
  assert.equal(withScreen('https://player.test/api/start?key=1', env), 'https://player.test/api/start?key=1&screen=front-screen-0001');
});

test('addresses on other hosts, or with no screen to name, are left alone', () => {
  assert.equal(withScreen('https://elsewhere.test/a.m3u8', env), 'https://elsewhere.test/a.m3u8');
  assert.equal(withScreen('/api/start?key=1', { location: env.location }), '/api/start?key=1');
});
