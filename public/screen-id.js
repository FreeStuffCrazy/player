// Tells the server which screen this page is, so a Tesla's front and rear screens
// can play at once: the server keeps their streams apart instead of replacing one
// with the other. The ID lasts for this tab, through reloads.
(() => {
  let id = '';
  try { id = sessionStorage.getItem('player-screen') || ''; } catch { /* a new one each load */ }
  if (!/^[a-zA-Z0-9-]{8,64}$/.test(id)) {
    id = (crypto.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`).slice(0, 64);
    try { sessionStorage.setItem('player-screen', id); } catch { /* fine */ }
  }
  // Media players that load an address themselves (not through fetch) add it from here.
  window.playerScreenId = id;
  const ours = url => { try { const u = new URL(url, location.origin); return u.origin === location.origin ? u : null; } catch { return null; } };

  const nativeFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    if (!ours(input instanceof Request ? input.url : String(input))) return nativeFetch(input, init);
    const headers = new Headers(init?.headers || (input instanceof Request ? input.headers : undefined));
    headers.set('X-Player-Screen', id);
    return nativeFetch(input, { ...init, headers });
  };

  // A beacon cannot carry a header, so its address does.
  const nativeBeacon = navigator.sendBeacon?.bind(navigator);
  if (nativeBeacon) {
    navigator.sendBeacon = (url, data) => {
      const target = ours(String(url));
      if (target) { target.searchParams.set('screen', id); return nativeBeacon(target.pathname + target.search, data); }
      return nativeBeacon(url, data);
    };
  }
})();
