import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describeBuild, readVersion } from '../version.js';

const HASH = '05513b7119ab95d7e1a716a4609f1ad43e763fe7';

test('a release is shown by its name, anything else by its short commit', () => {
  assert.equal(describeBuild(`${HASH} tag: v1.1.0`), 'v1.1.0');
  assert.equal(describeBuild(`${HASH} HEAD -> main, tag: 1.1-beta, tag: v1.1.0, origin/main`), 'v1.1.0');
  assert.equal(describeBuild(`${HASH} tag: 1.2-beta.2`), '05513b7', 'a beta');
  assert.equal(describeBuild(`${HASH} tag: v1.2.0-rc.1`), '05513b7', 'a prerelease');
  assert.equal(describeBuild(`${HASH} HEAD -> v9.9.9`), '05513b7', 'a branch named like a release is not one');
  assert.equal(describeBuild(`${HASH}\n`), '05513b7');
  for (const unknown of ['$Format:%H %D$', '', null, 'main', '<script>']) assert.equal(describeBuild(unknown), null);
});

test('a clone is read with git, and a filled-in file wins over it', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'player-version-'));
  const git = (...args) => execFileSync('git', ['-C', root, '-c', 'user.name=Test', '-c', 'user.email=test@example.test', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    assert.equal(readVersion(root), null, 'neither a file nor a clone');
    writeFileSync(path.join(root, 'build-version.txt'), '$Format:%H %D$\n');
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'One');
    const short = git('rev-parse', 'HEAD').slice(0, 7);
    assert.equal(readVersion(root), short);
    git('tag', '-a', '1.2-beta.2', '-m', 'beta');
    assert.equal(readVersion(root), short);
    git('tag', '-a', 'v1.2.0', '-m', 'release');
    assert.equal(readVersion(root), 'v1.2.0');
    writeFileSync(path.join(root, 'build-version.txt'), `${HASH} tag: v1.1.0\n`);
    assert.equal(readVersion(root), 'v1.1.0');
    writeFileSync(path.join(root, 'build-version.txt'), '$Format:%H %D$\n');
    mkdirSync(path.join(root, 'inside'));
    assert.equal(readVersion(path.join(root, 'inside')), null, 'a folder inside another repository does not take its version');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the popup shows it, and Git leaves the file to be filled in', () => {
  const read = name => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');
  assert.match(read('public/user-badge.js'), /versionLine\.textContent = `Version \$\{version\}`/);
  assert.match(read('.gitattributes'), /^build-version\.txt export-subst$/m);
});
