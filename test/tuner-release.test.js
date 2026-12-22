import test from 'node:test';
import assert from 'node:assert/strict';
import { createReleaser } from '../tuner-release.js';

test('a release that works is done; one that fails is kept and tried again until it works', async () => {
  let time = 0;
  const releaser = createReleaser({ now: () => time });
  let tries = 0;
  const work = async () => { tries += 1; if (tries < 3) throw new Error('busy'); };
  assert.equal(await releaser.release('op', work), false);
  assert.equal(releaser.pending, 1);
  await releaser.sweep();
  assert.equal(releaser.pending, 1, 'still failing');
  await releaser.sweep();
  assert.equal(releaser.pending, 0, 'let go');
  assert.equal(tries, 3);
  assert.equal(await releaser.release('other', async () => {}), true);
  assert.equal(releaser.pending, 0);
});

test('a release is given up on after a while, and said so', async () => {
  let time = 0;
  const gaveUp = [];
  const releaser = createReleaser({ giveUpAfterMs: 1000, now: () => time, onGiveUp: key => gaveUp.push(key) });
  await releaser.release('op', async () => { throw new Error('gone'); });
  time = 500; await releaser.sweep();
  assert.equal(releaser.pending, 1);
  time = 1500; await releaser.sweep();
  assert.equal(releaser.pending, 0);
  assert.deepEqual(gaveUp, ['op']);
});
