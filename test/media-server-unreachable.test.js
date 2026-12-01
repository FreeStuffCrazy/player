import test from 'node:test';
import assert from 'node:assert/strict';
import { isUnreachable } from '../media-server-wait.js';

test('a refused or failed connection counts as unreachable', () => {
  const refused = Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  assert.equal(isUnreachable(refused), true);
  assert.equal(isUnreachable(new TypeError('fetch failed')), true);
  assert.equal(isUnreachable(Object.assign(new Error('x'), { code: 'EHOSTUNREACH' })), true);
});

test('a timeout counts as unreachable', () => {
  assert.equal(isUnreachable(Object.assign(new Error('x'), { name: 'TimeoutError' })), true);
});

test('an error the server answered with does not', () => {
  assert.equal(isUnreachable(new Error('Not authenticated')), false);
  assert.equal(isUnreachable(Object.assign(new Error('x'), { status: 500 })), false);
  assert.equal(isUnreachable(undefined), false);
});
