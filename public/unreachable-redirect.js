// When the media server cannot be reached the player's own API answers 502 with this code.
// Whatever page the viewer is on, send them to the login page with a notice
// instead of leaving a broken page behind. Other failures are left to the page.
const nativeFetch = window.fetch.bind(window);
let redirecting = false;

async function unreachableAnswer(res) {
  try {
    const data = await res.clone().json();
    return data?.code === 'MEDIA_SERVER_UNREACHABLE' ? data : null;
  } catch {
    return null;
  }
}

window.fetch = async (...args) => {
  const res = await nativeFetch(...args);
  if (res.status === 502 && !redirecting) {
    const raw = args[0] instanceof Request ? args[0].url : String(args[0]);
    const url = new URL(raw, location.origin);
    const answer = url.origin === location.origin && url.pathname.startsWith('/api/') ? await unreachableAnswer(res) : null;
    if (answer) {
      redirecting = true;
      const back = new URLSearchParams({ unreachable: answer.reason === 'timeout' ? 'timeout' : '1', return: location.pathname + location.search });
      if (answer.ref) back.set('ref', answer.ref);
      location.href = `/login.html?${back}`;
    }
  }
  return res;
};
