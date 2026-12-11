// Each page of the player says which screen it is, so two screens signed in through one
// browser profile (a Tesla's front and rear screens) can play at the same time.
const SCREEN = /^[a-zA-Z0-9-]{8,64}$/;

// The screen a request came from, or null when the page didn't say.
export function screenFor(req) {
  const told = req?.headers?.['x-player-screen'] ?? req?.query?.screen;
  return typeof told === 'string' && SCREEN.test(told) ? told : null;
}

// The owner of playback: one signed-in session, and the screen it is playing on.
export function owner(sessionId, screen) {
  return sessionId && screen ? `${sessionId}#${screen}` : sessionId;
}

// Whether an owner is this session, on any of its screens.
export function inSession(ownerKey, sessionId) {
  return !!sessionId && (ownerKey === sessionId || String(ownerKey).startsWith(`${sessionId}#`));
}
