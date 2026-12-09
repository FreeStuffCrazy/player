import test from 'node:test';
import assert from 'node:assert/strict';
import { createSubtitleLoads } from '../subtitle-loads.js';

const later = (ms, value) => new Promise(resolve => setTimeout(() => resolve(value), ms));

test('a subtitle that is ready in time is returned at once', async () => {
  const loads = createSubtitleLoads({ waitMs: 200 });
  assert.deepEqual(await loads.get('a', async () => 'WEBVTT'), { text: 'WEBVTT' });
});

test('one that is slow answers "not yet", the job carries on, and the next ask gets its result', async () => {
  const loads = createSubtitleLoads({ waitMs: 20 });
  let started = 0;
  const load = async () => { started += 1; return later(80, 'WEBVTT'); };
  assert.deepEqual(await loads.get('a', load), { pending: true });
  assert.deepEqual(await loads.get('a', load), { pending: true }, 'asking again while it runs joins the same job');
  await later(120);
  assert.deepEqual(await loads.get('a', load), { text: 'WEBVTT' });
  assert.equal(started, 1);
});

test('who asks is part of the key: another viewer gets a job of their own', async () => {
  const loads = createSubtitleLoads({ waitMs: 50 });
  let started = 0;
  const load = async () => { started += 1; return 'x'; };
  await loads.get('one|item|2', load);
  await loads.get('two|item|2', load);
  assert.equal(started, 2);
});

test('a failure is passed on and not kept: the next ask tries afresh', async () => {
  const loads = createSubtitleLoads({ waitMs: 50 });
  let asks = 0;
  const load = async () => { if (++asks === 1) throw new Error('Jellyfin subtitle 500'); return 'ok'; };
  await assert.rejects(loads.get('a', load), /Jellyfin subtitle 500/);
  assert.deepEqual(await loads.get('a', load), { text: 'ok' });
});

test('a track there is none of (null) is an answer too', async () => {
  const loads = createSubtitleLoads({ waitMs: 50 });
  assert.deepEqual(await loads.get('a', async () => null), { text: null });
});

test('a job that never finishes is ended, and counts as a failure', async () => {
  const loads = createSubtitleLoads({ waitMs: 200, jobMs: 30 });
  await assert.rejects(loads.get('a', () => new Promise(() => {})), /took too long/);
  assert.equal(loads.size(), 0);
});

test('finished results are forgotten after a while, and only a few are kept', async () => {
  let clock = 0;
  const loads = createSubtitleLoads({ waitMs: 50, keepMs: 1000, maxKept: 2, now: () => clock });
  for (const key of ['a', 'b', 'c']) await loads.get(key, async () => key);
  await loads.get('d', async () => 'd');
  assert.ok(loads.size() <= 3, 'never more than maxKept finished ones, plus the new one');
  clock = 5000;
  await loads.get('e', async () => 'e');
  assert.equal(loads.size(), 1, 'the old ones are gone');
});

test('only a few extractions run at once; another is told to wait', async () => {
  const loads = createSubtitleLoads({ waitMs: 10, maxJobs: 2 });
  const never = () => new Promise(() => {});
  await loads.get('a', never);
  await loads.get('b', never);
  await assert.rejects(loads.get('c', never), error => error.code === 'SUBTITLES_BUSY');
  assert.deepEqual(await loads.get('a', never), { pending: true }, 'one already running can still be asked about');
});
