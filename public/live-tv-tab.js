// The Live TV tab for a media server that has its own Live TV (tuners and a guide). A server without it shows no tab.
const enabled = await fetch('/api/library/live/available').then(res => (res.ok ? res.json() : null)).then(data => data?.enabled === true).catch(() => false);
if (enabled) await import('/live-tv-view.js');
