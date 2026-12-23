// A media server that has not answered in time is usually busy, not broken: a drive
// spinning up after sleeping, or a transcoder starting. The proxy then answers 503
// with Retry-After, and the player asks again for a while (public/engine/media-retry.js)
// instead of giving up on the stream.

export const MEDIA_SERVER_SLOW = 'MEDIA_SERVER_SLOW';
export const RETRY_AFTER_SECONDS = 1;

// How long to wait for a page of a library's list. A big library on slow hardware, or a server at the end of a slow
// upload, needs longer than the 10 seconds everything else gets. (A server that is down still fails after 10: that is
// how long fetch tries to connect.)
export const LIBRARY_LIST_TIMEOUT_MS = 30_000;

// True for the error AbortSignal.timeout() raises.
export const isTimeout = err => err?.name === 'TimeoutError';

export function sendMediaServerSlow(res) {
  res.set('Retry-After', String(RETRY_AFTER_SECONDS));
  return res.status(503).json({ code: MEDIA_SERVER_SLOW, error: 'The media server is taking a while to answer' });
}

// A media server that cannot be reached at all (down, wrong address, no route), as opposed to one that answered
// with an error. The page sends the viewer back to sign in for this (public/unreachable-redirect.js).
export const MEDIA_SERVER_UNREACHABLE = 'MEDIA_SERVER_UNREACHABLE';
const CONNECT_FAILURES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'ETIMEDOUT', 'EAI_AGAIN', 'UND_ERR_CONNECT_TIMEOUT']);
export const isUnreachable = err => isTimeout(err) || CONNECT_FAILURES.has(err?.code) || CONNECT_FAILURES.has(err?.cause?.code)
  || (err instanceof TypeError && err.message === 'fetch failed');
