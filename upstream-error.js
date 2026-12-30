import crypto from 'node:crypto';
import { MEDIA_SERVER_UNREACHABLE, isTimeout, isUnreachable } from './media-server-wait.js';
import { safeError } from './security.js';

const SERVER_NAMES = { plex: 'Plex', jellyfin: 'Jellyfin', emby: 'Emby' };

// What went wrong with a media-server call, in words for the viewer and a code for whoever they ask for help.
// Only wording from here (or safeError) is ever sent: an error's own message can hold addresses and tokens.
// `staysOnPage`: a timeout is left to the page to show, instead of sending the viewer to sign in again.
export function describeUpstreamError(err, type, { staysOnPage = false } = {}) {
  const server = SERVER_NAMES[type] || 'The media server';
  // A server plugin may explain the failure itself.
  if (typeof err?.userMessage === 'string') return { code: err.serverGone ? 'SERVER_GONE' : 'SERVER_UNAVAILABLE', error: err.userMessage.slice(0, 300), ...(Number.isInteger(err.status) ? { upstreamStatus: err.status } : {}) };
  if (isTimeout(err)) return { code: staysOnPage ? 'MEDIA_SERVER_TIMEOUT' : MEDIA_SERVER_UNREACHABLE, reason: 'timeout', error: `${server} took too long to answer` };
  if (isUnreachable(err)) return { code: MEDIA_SERVER_UNREACHABLE, reason: 'connection', error: `${server} could not be reached` };
  if (err?.code === 'RESPONSE_TOO_LARGE') return { code: 'RESPONSE_TOO_LARGE', error: `${server} sent more data at once than the player accepts` };
  if (Number.isInteger(err?.status) && err.status >= 300 && err.status < 600) {
    // Something between the player and the server (a relay) answered in its place.
    if (word(err.answeredBy)) return { code: 'MEDIA_SERVER_ERROR', upstreamStatus: err.status, error: `The connection to ${server} failed (HTTP ${err.status})` };
    const error = err.status === 401 ? `${server} no longer accepts this sign-in (HTTP 401)` : `${server} answered with an error (HTTP ${err.status})`;
    return { code: 'MEDIA_SERVER_ERROR', upstreamStatus: err.status, error };
  }
  if (err instanceof SyntaxError) return { code: 'BAD_RESPONSE', error: `${server} sent an answer the player could not read` };
  return { code: 'REQUEST_FAILED', error: safeError(err) };
}

const word = value => (typeof value === 'string' && /^[\w.-]{1,60}$/.test(value) ? value : null);

// Answers a failed media-server call, and logs it under the same short reference the page shows, so a screenshot
// leads to the line in the log. The query is left out of the log (it can hold what someone searched for), except paging.
export function sendUpstreamFailure(req, res, err, options = {}) {
  const { described, ref, ms } = logUpstreamFailure(req, err, options);
  res.status(502).json({ ...described, ref, ...(ms === undefined ? {} : { ms }) });
}

export function logUpstreamFailure(req, err, { type, startedAt, staysOnPage } = {}) {
  const described = describeUpstreamError(err, type, { staysOnPage });
  const ref = crypto.randomBytes(3).toString('hex');
  const ms = Number.isFinite(startedAt) ? Date.now() - startedAt : undefined;
  const start = /^\d{1,7}$/.test(req.query?.start || '') ? req.query.start : null;
  const cause = [err?.name, err?.code, err?.cause?.code].map(word).filter(Boolean).join('/');
  console.error(`[upstream] ref=${ref} ${req.method} ${req.baseUrl || ''}${req.path} server=${word(type) || 'unknown'}`
    + `${word(err?.via) ? ` via=${err.via}` : ''}${word(err?.answeredBy) ? ` from=${err.answeredBy}` : ''} code=${described.code}`
    + `${described.reason ? ` reason=${described.reason}` : ''}${described.upstreamStatus ? ` status=${described.upstreamStatus}` : ''}`
    + `${start ? ` start=${start}` : ''}${ms === undefined ? '' : ` ms=${ms}`}${cause ? ` cause=${cause}` : ''}`);
  return { described, ref, ms };
}
