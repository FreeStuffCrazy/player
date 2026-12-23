// Failures to load something, in words for the viewer, with a line of details that makes a screenshot of them useful.

const text = (value, max) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

// The error for an answer that was not OK. `data` is its JSON body, if it had one.
export function responseError(url, status, data) {
  const code = text(data?.code, 60);
  const explained = code && text(data?.error, 300);
  return Object.assign(new Error(explained || `The player answered with an error (HTTP ${status})`), {
    status, code: explained ? code : null, url,
    ref: text(data?.ref, 12), upstreamStatus: Number.isInteger(data?.upstreamStatus) ? data.upstreamStatus : null,
    ms: Number.isFinite(data?.ms) ? data.ms : null,
  });
}

// fetch, answering JSON, with failures explained.
export async function fetchJson(url, { signal } = {}) {
  let res;
  try {
    res = await fetch(url, { signal });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw Object.assign(new Error('The player itself could not be reached'), { code: 'PLAYER_UNREACHABLE', url });
  }
  if (!res.ok) throw responseError(url, res.status, await res.json().catch(() => null));
  return res.json();
}

// The small print under a failure: what was asked for, what came back, and when.
// Of the address only the path and the paging are shown, never a search.
export function errorDetails(err, now = new Date()) {
  const details = [];
  if (err?.ref) details.push(`Ref ${err.ref}`);
  if (err?.code) details.push(err.code);
  if (err?.status) details.push(`HTTP ${err.status}${err.upstreamStatus ? ` (media server ${err.upstreamStatus})` : ''}`);
  if (err?.url) {
    const url = new URL(err.url, 'http://player.invalid');
    const start = url.searchParams.get('start');
    details.push(`${url.pathname}${start && start !== '0' ? ` from item ${start}` : ''}`);
  }
  if (Number.isFinite(err?.ms)) details.push(`${(err.ms / 1000).toFixed(1)} s`);
  details.push(`${now.toISOString().slice(0, 16).replace('T', ' ')} UTC`);
  return details.join(' · ');
}
