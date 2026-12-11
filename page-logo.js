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
