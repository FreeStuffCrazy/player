import { readFileSync } from 'node:fs';

// The login and browse pages load their logo from the FreeStuffCrazy site. A plugin can supply another
// https address for it with getLogoUrl(); without one the pages are served as they are.
export const DEFAULT_LOGO_URL = 'https://freestuffcrazy.com/icons/freestuffcrazy-logo.svg';

// The plugin's address as a string, or null for none. Anything but a plain https address is refused.
export function pageLogoUrl(value) {
  if (value === undefined || value === null || value === '') return null;
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password) throw new Error('getLogoUrl must return a plain https address');
  return url.href;
}

export function withPageLogo(html, logoUrl) {
  if (!logoUrl) return html;
  const attribute = logoUrl.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return html.split(DEFAULT_LOGO_URL).join(attribute);
}

// The login and browse pages with the plugin's logo swapped in. Each route names its own file: none is built from
// the request, so /login/ and /LOGIN reach the login page (as they do without a logo) and nothing else can be opened.
// The file is read on each request: the security headers hash it on each request, so a copy kept from start-up
// would stop matching its own hashes after an edit.
export function servePagesWithLogo(app, logoUrl, root = 'public') {
  const send = name => (_req, res) => res.type('html').send(withPageLogo(readFileSync(`${root}/${name}.html`, 'utf8'), logoUrl));
  app.get(['/login', '/login.html'], send('login'));
  app.get(['/browse', '/browse.html'], send('browse'));
}
