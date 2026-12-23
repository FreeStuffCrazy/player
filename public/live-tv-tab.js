// The Live TV tab for a media server that has its own Live TV (tuners and a guide). A server without it shows no tab.
// The page waits for this before it draws anything, so a slow server gets a few seconds, unless Live TV is what was asked for.
// (The server keeps the answer once it has it, so the next page has the tab.)
const wanted = new URLSearchParams(location.search).get('tab') === 'live';
const enabled = await fetch('/api/library/live/available', wanted ? {} : { signal: AbortSignal.timeout(3000) }).then(res => (res.ok ? res.json() : null)).then(data => data?.enabled === true).catch(() => false);
if (enabled) await import('/live-tv-view.js');
