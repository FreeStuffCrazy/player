import test from 'node:test';
import assert from 'node:assert/strict';
import { createScreenPositions } from '../screen-positions.js';

const FRONT = 'front-screen-0001';
const REAR = 'rear-screen-00002';
const THIRD = 'third-screen-0003';

function setup() {
  const clock = { at: 1_000_000 };
  const positions = createScreenPositions({ now: () => clock.at });
  const open = (screen, label = 'Screen') => positions.seen('g1', screen, { label, title: '', activity: 'browsing' });
  const play = (screen, timeMs = 1000, state = 'playing', itemId = '42', group = 'g1', shown = false) => positions.record(group, screen, { itemId, timeMs, state, shown });
  return { clock, positions, open, play };
}

test('a controlled screen waits until its controller plays something, then finds it where it has got to', () => {
  const { clock, positions, open, play } = setup();
  open(FRONT, 'Front'); open(REAR, 'Rear');
  assert.deepEqual(positions.drive('g1', FRONT, REAR), { ok: true });
  assert.deepEqual(positions.follow('g1', REAR), { by: { id: FRONT, label: 'Front' }, waiting: true });
  clock.at += 10_000;
  play(FRONT, 5000, 'playing', '77');
  clock.at += 4000;
  assert.deepEqual(positions.follow('g1', REAR), { by: { id: FRONT, label: 'Front' }, itemId: '77', timeMs: 9000, state: 'playing' });
});

test('a paused controller stays where it paused', () => {
  const { clock, positions, open, play } = setup();
  open(FRONT); open(REAR);
  play(FRONT, 600_000, 'paused');
  positions.drive('g1', FRONT, REAR);
  for (let i = 0; i < 300; i++) { clock.at += 1000; positions.follow('g1', REAR); }
  assert.equal(positions.follow('g1', REAR).timeMs, 600_000);
  assert.equal(positions.follow('g1', REAR).state, 'paused');
});

test('the controlled screen goes where the controller goes, and waits while it is between videos, however long', () => {
  const { clock, positions, open, play } = setup();
  open(FRONT); open(REAR);
  play(FRONT, 5000, 'playing', '42');
  positions.drive('g1', FRONT, REAR);
  clock.at += 1000;
  play(FRONT, 0, 'playing', '43');
  assert.equal(positions.follow('g1', REAR).itemId, '43');
  positions.record('g1', FRONT, { itemId: '43', timeMs: 9000, state: 'stopped' });
  assert.equal(positions.follow('g1', REAR).gone, true);
  for (let i = 1; i <= 3600; i++) { clock.at += 1000; positions.follow('g1', REAR); if (i % 20 === 0) open(FRONT); } // its page stays open
  assert.equal(positions.follow('g1', REAR).gone, true, 'still held after an hour');
  play(FRONT, 0, 'playing', '44');
  assert.equal(positions.follow('g1', REAR).itemId, '44');
});

test('a controlled screen that stops or leaves a page keeps its link; only it, or its controller, ends it', () => {
  const { positions, open, play } = setup();
  open(FRONT); open(REAR);
  play(FRONT);
  positions.drive('g1', FRONT, REAR);
  play(REAR, 1, 'playing', '42');
  positions.record('g1', REAR, { itemId: '42', timeMs: 5, state: 'stopped' }); // its page changed
  assert.ok(positions.follow('g1', REAR));
  positions.unlink('g1', REAR);
  assert.equal(positions.follow('g1', REAR), null);
  positions.drive('g1', FRONT, REAR);
  positions.release('g1', FRONT, REAR);
  assert.equal(positions.follow('g1', REAR), null);
  positions.drive('g1', FRONT, REAR);
  positions.release('g1', THIRD, REAR);
  assert.ok(positions.follow('g1', REAR), 'someone else cannot release it');
});

test('there is no loop and no chain: a controlled screen cannot control, nor a controller be controlled', () => {
  const { positions, open } = setup();
  open(FRONT); open(REAR); open(THIRD);
  assert.equal(positions.drive('g1', FRONT, REAR).ok, true);
  assert.deepEqual(positions.drive('g1', REAR, THIRD), { ok: false, reason: 'following' });
  assert.deepEqual(positions.drive('g1', THIRD, FRONT), { ok: false, reason: 'leading' });
  assert.deepEqual(positions.drive('g1', FRONT, FRONT), { ok: false, reason: 'error' });
  assert.equal(positions.drive('g1', FRONT, THIRD).ok, true, 'a controller can control several');
  assert.deepEqual(positions.controlling('g1', FRONT).map(s => s.id), [REAR, THIRD]);
  assert.equal(positions.followersOf('g1', FRONT), 2);
});

test('a screen that is not open cannot be controlled', () => {
  const { positions, open } = setup();
  open(FRONT);
  assert.deepEqual(positions.drive('g1', FRONT, REAR), { ok: false, reason: 'gone' });
});

test('the link lapses when the controlled screen stops asking, or the controller goes', () => {
  const a = setup();
  a.open(FRONT); a.open(REAR);
  a.positions.drive('g1', FRONT, REAR);
  a.clock.at += 31_000;
  a.open(FRONT); a.open(REAR);
  assert.equal(a.positions.follow('g1', REAR), null, 'it stopped asking');
  const b = setup();
  b.open(FRONT); b.open(REAR);
  b.positions.drive('g1', FRONT, REAR);
  for (let i = 0; i < 200; i++) { b.clock.at += 1000; b.positions.follow('g1', REAR); b.open(REAR); } // the controller closed
  assert.equal(b.positions.follow('g1', REAR), null);
});

test('a controller moving between pages keeps its link, and a lead kept for its followers goes with the last of them', () => {
  const { clock, positions, open, play } = setup();
  open(FRONT); open(REAR); open(THIRD);
  play(FRONT);
  positions.drive('g1', FRONT, REAR);
  positions.drive('g1', FRONT, THIRD);
  positions.record('g1', FRONT, { itemId: '42', timeMs: 1, state: 'stopped' });
  for (let i = 0; i < 60; i++) { clock.at += 1000; positions.follow('g1', REAR); positions.follow('g1', THIRD); if (i % 20 === 0) open(FRONT); }
  assert.equal(positions.follow('g1', REAR).gone, true);
  positions.unlink('g1', REAR);
  assert.equal(positions.follow('g1', THIRD).gone, true, 'one still waits for it');
  positions.unlink('g1', THIRD);
  assert.equal(positions.controlling('g1', FRONT).length, 0);
});

test('a paused controlled screen that keeps asking stays linked', () => {
  const { clock, positions, open, play } = setup();
  open(FRONT); open(REAR);
  play(FRONT, 1000, 'paused'); play(REAR, 1000, 'paused');
  positions.drive('g1', FRONT, REAR);
  for (let i = 1; i <= 1500; i++) { clock.at += 1000; positions.follow('g1', REAR); if (i % 100 === 0) open(FRONT); }
  assert.equal(positions.follow('g1', REAR).state, 'paused');
});

test('reports without a group or a screen, or in another state, are ignored', () => {
  const { positions, open } = setup();
  open(FRONT); open(REAR);
  positions.record(null, FRONT, { itemId: '42', timeMs: 1000, state: 'playing' });
  positions.record('g1', null, { itemId: '42', timeMs: 1000, state: 'playing' });
  positions.record('g1', FRONT, { itemId: '42', timeMs: 1000, state: 'buffering' });
  positions.drive('g1', FRONT, REAR);
  assert.equal(positions.follow('g1', REAR).waiting, true);
});

test('a screen lists the other open screens of its group, telling alike ones apart, and who controls them', () => {
  const { clock, positions, play } = setup();
  positions.seen('g1', FRONT, { label: 'Tesla 1800x1083', activity: 'browsing' });
  clock.at += 10; positions.seen('g1', REAR, { label: 'Tesla 1800x1083', title: 'Alien', activity: 'watching' });
  clock.at += 10; positions.seen('g1', THIRD, { label: 'Chrome on Mac', activity: 'browsing' });
  positions.seen('g2', 'other-account-0001', { label: 'Elsewhere' });
  play(REAR, 1000, 'paused', '5');
  positions.drive('g1', FRONT, THIRD);
  assert.deepEqual(positions.others('g1', FRONT), [
    { id: REAR, label: 'Tesla 1800x1083', title: 'Alien', activity: 'watching', state: 'paused', link: null },
    { id: THIRD, label: 'Chrome on Mac', title: '', activity: 'browsing', state: null, link: 'yours' },
  ]);
  assert.equal(positions.others('g1', REAR).find(s => s.id === THIRD).link, 'other');
  positions.seen('g1', 'fourth-screen-004', { label: 'Tesla 1800x1083' });
  assert.deepEqual(positions.others('g1', THIRD).filter(s => s.id !== FRONT).map(s => s.label), ['Tesla 1800x1083 (2)', 'Tesla 1800x1083 (3)']);
  clock.at += 151_000;
  assert.deepEqual(positions.others('g1', THIRD).map(s => s.id), [REAR], 'a page that stopped saying it is open is gone; one with a paused video is kept');
});

test('a group keeps track of only a handful of screens', () => {
  const { positions, open } = setup();
  for (let i = 0; i < 8; i++) open(`screen-number-${i}0000`);
  open('one-too-many-0009');
  assert.equal(positions.others('g1', REAR).length, 8);
  assert.deepEqual(positions.drive('g1', 'screen-number-00000', 'one-too-many-0009'), { ok: false, reason: 'gone' });
});

test('a screen that closes is gone in seconds, but one only changing page is not', () => {
  const { clock, positions, open, play } = setup();
  open(FRONT, 'Front'); open(REAR, 'Rear');
  play(FRONT);
  positions.drive('g1', FRONT, REAR);
  positions.leaving('g1', FRONT); // its page is going
  clock.at += 4000;
  open(FRONT, 'Front'); // the next page
  for (let i = 0; i < 20; i++) { clock.at += 1000; positions.follow('g1', REAR); }
  assert.ok(positions.follow('g1', REAR), 'still controlled');
  assert.deepEqual(positions.others('g1', REAR).map(s => s.id), [FRONT]);
  positions.record('g1', FRONT, { itemId: '42', timeMs: 5, state: 'stopped' });
  positions.leaving('g1', FRONT); // closed for good
  for (let i = 0; i < 10; i++) { clock.at += 1000; positions.follow('g1', REAR); }
  assert.ok(positions.follow('g1', REAR), 'its next page may be slow to load, and the link waits for it');
  for (let i = 0; i < 6; i++) { clock.at += 1000; positions.follow('g1', REAR); }
  assert.equal(positions.follow('g1', REAR), null, 'released, however it was playing');
  assert.deepEqual(positions.others('g1', REAR), []);
});

test('a screen controlled by one screen is not taken by another', () => {
  const { positions, open } = setup();
  open(FRONT); open(REAR); open(THIRD);
  assert.equal(positions.drive('g1', FRONT, REAR).ok, true);
  assert.deepEqual(positions.drive('g1', THIRD, REAR), { ok: false, reason: 'taken' });
  assert.equal(positions.drive('g1', FRONT, REAR).ok, true, 'the same controller may ask again');
  positions.release('g1', FRONT, REAR);
  assert.equal(positions.drive('g1', THIRD, REAR).ok, true, 'once let go');
});

test('a group nobody has touched in a while is tidied by the sweep', () => {
  const { clock, positions, open, play } = setup();
  open(FRONT); open(REAR);
  play(FRONT, 1000, 'paused');
  positions.drive('g1', FRONT, REAR);
  clock.at += 31 * 60_000;
  positions.sweep();
  assert.equal(positions.follow('g1', REAR), null);
  assert.deepEqual(positions.others('g1', THIRD), []);
});

test('a controller that is quiet for a while (a stall, or a page in the background) is kept', () => {
  const { clock, positions, open, play } = setup();
  open(FRONT); open(REAR);
  play(FRONT, 1000, 'playing', '42');
  positions.drive('g1', FRONT, REAR);
  for (let i = 0; i < 60; i++) { clock.at += 1000; positions.follow('g1', REAR); } // a minute without a report
  assert.equal(positions.follow('g1', REAR).itemId, '42');
});

test('the controller is told which of its screens have not got its video up yet', () => {
  const { positions, open, play } = setup();
  open(FRONT); open(REAR); open(THIRD);
  positions.drive('g1', FRONT, REAR);
  positions.drive('g1', FRONT, THIRD);
  assert.deepEqual(positions.controlling('g1', FRONT).map(s => s.loading), [false, false], 'nothing playing yet, nothing to wait for');
  play(FRONT, 0, 'playing', '77');
  assert.deepEqual(positions.controlling('g1', FRONT).map(s => s.loading), [true, true]);
  play(REAR, 0, 'paused', '41'); // still on the video before
  assert.equal(positions.controlling('g1', FRONT)[0].loading, true);
  play(REAR, 0, 'paused', '77'); // on the video, but no picture yet
  assert.equal(positions.controlling('g1', FRONT)[0].loading, true);
  play(REAR, 0, 'paused', '77', 'g1', true); // up (it may still wait for a tap to start)
  assert.deepEqual(positions.controlling('g1', FRONT).map(s => [s.id, s.loading]), [[REAR, false], [THIRD, true]]);
  positions.record('g1', FRONT, { itemId: '77', timeMs: 5, state: 'stopped' }); // between videos: nothing to wait for
  assert.deepEqual(positions.controlling('g1', FRONT).map(s => s.loading), [false, false]);
});
