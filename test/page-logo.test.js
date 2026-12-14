import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DEFAULT_LOGO_URL, pageLogoUrl, withPageLogo } from '../page-logo.js';

test('without a plugin address the pages are unchanged', () => {
  assert.equal(pageLogoUrl(undefined), null);
  assert.equal(pageLogoUrl(null), null);
  assert.equal(pageLogoUrl(''), null);
  const html = `<img src="${DEFAULT_LOGO_URL}">`;
  assert.equal(withPageLogo(html, null), html);
});

test('only a plain https address is accepted', () => {
  assert.equal(pageLogoUrl('https://example.com/logo.svg'), 'https://example.com/logo.svg');
  for (const bad of ['http://example.com/logo.svg', 'javascript:alert(1)', 'https://u:p@example.com/logo.svg', 'not a url']) assert.throws(() => pageLogoUrl(bad), undefined, bad);
});

test('the login and browse pages get the address, quoted safely', () => {
  const url = pageLogoUrl('https://example.com/a.svg?x=1&y="2"');
  for (const name of ['login', 'browse']) {
    const source = readFileSync(new URL(`../public/${name}.html`, import.meta.url), 'utf8');
    assert.ok(source.includes(DEFAULT_LOGO_URL));
    const out = withPageLogo(source, url);
    assert.ok(!out.includes(DEFAULT_LOGO_URL));
    assert.ok(out.includes('src="https://example.com/a.svg?x=1&amp;y=%222%22"'));
  }
});

test('the server asks plugins for the address and serves only those two pages with it', () => {
  const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(server, /firstPluginWith\(plugins, 'getLogoUrl'\)/);
  assert.match(server, /if \(logoUrl\) servePagesWithLogo\(app, logoUrl\);/);
  const pages = readFileSync(new URL('../page-logo.js', import.meta.url), 'utf8');
  assert.match(pages, /app\.get\(\['\/login', '\/login\.html'\], send\('login'\)\)/);
  assert.match(pages, /app\.get\(\['\/browse', '\/browse\.html'\], send\('browse'\)\)/);
  assert.equal((pages.match(/app\.get\(/g) || []).length, 2, 'only those two pages');
});

test('the pages with a plugin logo are read on each request, to match the hashes the security headers take on each request', () => {
  const pages = readFileSync(new URL('../page-logo.js', import.meta.url), 'utf8');
  const hook = pages.slice(pages.indexOf('export function servePagesWithLogo'));
  assert.match(hook, /\(_req, res\) => res\.type\('html'\)\.send\(withPageLogo\(readFileSync\(`\$\{root\}\/\$\{name\}\.html`/);
  assert.doesNotMatch(hook, /new Map/);
});

import express from 'express';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { servePagesWithLogo } from '../page-logo.js';

test('the login and browse pages carry the plugin logo whichever way the address is written, and only they are served', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'logo-pages-'));
  try {
    writeFileSync(path.join(root, 'login.html'), `<img src="${DEFAULT_LOGO_URL}">login`);
    writeFileSync(path.join(root, 'browse.html'), `<img src="${DEFAULT_LOGO_URL}">browse`);
    writeFileSync(path.join(root, 'secret.html'), 'not served');
    const app = express();
    servePagesWithLogo(app, 'https://logo.example/a.svg', root);
    const server = app.listen(0);
    try {
      const base = `http://127.0.0.1:${server.address().port}`;
      const get = async (address) => { const res = await fetch(base + address); return { status: res.status, body: await res.text() }; };
      for (const address of ['/login', '/login.html', '/login/', '/LOGIN', '/Login.html', '/login?x=1']) {
        const { status, body } = await get(address);
        assert.equal(status, 200, address);
        assert.ok(body.includes('https://logo.example/a.svg') && body.endsWith('login'), `${address} is the login page with the plugin logo`);
      }
      for (const address of ['/browse', '/browse.html', '/browse/', '/BROWSE']) {
        const { status, body } = await get(address);
        assert.equal(status, 200, address);
        assert.ok(body.includes('https://logo.example/a.svg') && body.endsWith('browse'), `${address} is the browse page with the plugin logo`);
      }
      for (const address of ['/secret', '/secret.html', '/login%2F..%2Fsecret', '/login/..%2Fsecret', '/%2e%2e/secret']) {
        const { status, body } = await get(address);
        assert.notEqual(status, 200, address);
        assert.ok(!body.includes('not served'), address);
      }
      writeFileSync(path.join(root, 'login.html'), `<img src="${DEFAULT_LOGO_URL}">edited`);
      assert.ok((await get('/login')).body.endsWith('edited'), 'an edit shows on the next request');
    } finally { server.close(); }
  } finally { rmSync(root, { recursive: true, force: true }); }
});
