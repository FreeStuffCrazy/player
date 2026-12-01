// When the media server cannot be reached the player's own API answers 502 with this code.
// Whatever page the viewer is on, send them to the login page with a notice
// instead of leaving a broken page behind. Other failures are left to the page.
const nativeFetch = window.fetch.bind(window);
let redirecting = false;

async function saysUnreachable(res) {
  try {
    return (await res.clone().json())?.code === 'MEDIA_SERVER_UNREACHABLE';
  } catch {
    return false;
  }
}

window.fetch = async (...args) => {
  const res = await nativeFetch(...args);
  if (res.status === 502 && !redirecting) {
    const raw = args[0] instanceof Request ? args[0].url : String(args[0]);
    const url = new URL(raw, location.origin);
    if (url.origin === location.origin && url.pathname.startsWith('/api/') && await saysUnreachable(res)) {
      redirecting = true;
      const back = new URLSearchParams({ unreachable: '1', return: location.pathname + location.search });
      location.href = `/login.html?${back}`;
    }
  }
  return res;
};
