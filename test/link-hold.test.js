import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const html = readFileSync(new URL('../public/canvas2.html', import.meta.url), 'utf8');

// The controller's wait for linked screens that are still loading.
function hold() {
  const start = html.indexOf('      const HOLD_MAX_MS =');
  const end = html.indexOf('      // Every couple of seconds, is another screen controlling this one', start);
  assert.ok(start > 0 && end > start);
  let now = 100000;
  const pauses = [];
  const player = { state: 'playing', pause() { pauses.push(now); this.state = 'paused'; }, play() { this.state = 'playing'; } };
  const context = { performance: { now: () => now }, isLive: false, isMusic: false, syncLocked: false, player, showBanner() {}, hideBanner() {} };
  vm.runInNewContext(`${html.slice(start, end)}; globalThis.holdForControlled = holdForControlled;`, context);
  return { context, pauses, advance: ms => { now += ms; } };
}

test('a screen that did not load in time is not waited for again while it stays unloaded', () => {
  const { context, pauses, advance } = hold();
  const stuck = [{ id: 'rear', label: 'Rear', loading: true }];
  context.holdForControlled(stuck);
  assert.equal(pauses.length, 1);
  advance(31000);
  context.holdForControlled(stuck); // gave up: resumes
  assert.equal(context.player.state, 'playing');
  for (let i = 0; i < 100; i++) { advance(2000); context.holdForControlled(stuck); }
  assert.equal(pauses.length, 1, 'two more minutes of the same screen being stuck pause nothing');
  // It comes up, and later is loading again (after a seek): that is waited for.
  context.holdForControlled([{ id: 'rear', label: 'Rear', loading: false }]);
  advance(11000);
  context.holdForControlled(stuck);
  assert.equal(pauses.length, 2);
});

// The progress report's queue keeps a forced report forced.
test('a forced report asked for while another is on its way goes forced', () => {
  const start = html.indexOf('      function reportProgress(state,');
  const end = html.indexOf('      // Keep the address in step with playback', start);
  assert.ok(start > 0 && end > start);
  const bodies = [];
  let release;
  const context = {
    itemKey: 'k', player: { clock: { currentTime: 5 }, duration: 100 }, deviceKind: 'x', isMusic: false, pictureUp: () => true,
    lastReportedState: 'paused', lastReportedMs: 5000, reportInFlight: false, queuedReport: null,
    navigator: {}, handleQuotaExceeded() {},
    fetch: (_url, init) => { bodies.push(JSON.parse(init.body)); return new Promise(resolve => { release = () => resolve({ status: 200 }); }); },
  };
  vm.runInNewContext(`${html.slice(start, end)}; globalThis.reportProgress = reportProgress; globalThis.state = () => ({ reportInFlight, queuedReport });`, context);
  context.reportProgress('paused', { force: true }); // in flight
  context.reportProgress('paused', { force: true }); // the picture coming up meanwhile: queued, and the same as the state just sent
  release();
  return new Promise(resolve => setTimeout(resolve, 10)).then(() => {
    assert.equal(bodies.length, 2, 'the queued forced report was sent, not dropped as a repeat');
    assert.equal(bodies[1].state, 'paused');
  });
});
