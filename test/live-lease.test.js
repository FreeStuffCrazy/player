import test from 'node:test';
import assert from 'node:assert/strict';
import { watchLease } from '../live-lease.js';

function clock() {
  let time = 0, tick = null, cleared = false;
  return {
    now: () => time,
    advance(ms) { time += ms; tick?.(); },
    setTimer: fn => { tick = fn; return { unref() {} }; },
    clearTimer: () => { cleared = true; tick = null; },
    get cleared() { return cleared; },
  };
}

test('a stream whose page keeps reporting is left alone, and one that goes quiet is ended once', () => {
  const c = clock();
  let beat = 0;
  const ended = [];
  watchLease({ lastBeat: () => beat, leaseMs: 120000, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, onExpired: () => ended.push(c.now()) });
  for (let i = 1; i <= 20; i++) { c.advance(15000); beat = c.now(); }
  assert.deepEqual(ended, [], 'reporting every 15 s for five minutes');
  c.advance(60000);
  c.advance(60000);
  assert.deepEqual(ended, [], 'exactly two minutes of quiet is not yet over');
  c.advance(15000);
  assert.deepEqual(ended, [c.now()]);
  assert.equal(c.cleared, true, 'the watch ends with the stream');
});

test('the watch can be stopped when the stream ends by itself', () => {
  const c = clock();
  const stop = watchLease({ lastBeat: () => 0, now: c.now, setTimer: c.setTimer, clearTimer: c.clearTimer, onExpired: () => assert.fail('already stopped') });
  stop();
  c.advance(10 * 60000);
});
