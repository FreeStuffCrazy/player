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
  assert.match(server, /\['\/login', '\/login\.html', '\/browse', '\/browse\.html'\]/);
});

test('the pages with a plugin logo are read on each request, to match the hashes the security headers take on each request', () => {
  const server = readFileSync('server.js', 'utf8');
  const hook = server.slice(server.indexOf('if (logoUrl) {'), server.indexOf('// Use browse.html as the landing page.'));
  assert.match(hook, /readFileSync\(`public\/\$\{name\}\.html`/);
  assert.doesNotMatch(hook, /new Map/);
});
