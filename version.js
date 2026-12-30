import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// What this copy of the player is, for a viewer to pass on when something goes wrong: the release ("v1.1.0") when it
// is exactly one, otherwise the short commit. A beta or a branch shows its commit, which says more than its name.
//
// Every way of installing gives the same line, `git log -1 --format='%H %D'` (the commit, then its branches and tags):
// a clone is asked directly, and build-version.txt holds it for a Docker image (written by the Dockerfile), a GitHub
// source archive (filled in through .gitattributes) and `npm run release:source`.
const RELEASE_TAG = /^v\d+\.\d+\.\d+$/;

export function describeBuild(line) {
  const match = /^([0-9a-f]{40})(?: (.*))?$/.exec(String(line ?? '').trim());
  if (!match) return null;
  const release = (match[2] || '').split(',').map(ref => /^tag: (.+)$/.exec(ref.trim())?.[1]).find(tag => RELEASE_TAG.test(tag || ''));
  return release || match[1].slice(0, 7);
}

export const gitBuildLine = root => execFileSync('git', ['-C', root, 'log', '-1', '--decorate-refs=refs/tags', '--format=%H %D'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] }).trim();

// null when it cannot be told (a copy of the files with neither).
export function readVersion(root = path.dirname(fileURLToPath(import.meta.url))) {
  let written = null;
  try { written = describeBuild(readFileSync(path.join(root, 'build-version.txt'), 'utf8')); } catch { /* not there */ }
  if (written) return written;
  // Only this folder's own repository, never one it happens to sit inside.
  if (!existsSync(path.join(root, '.git'))) return null;
  try { return describeBuild(gitBuildLine(root)); } catch { return null; }
}
