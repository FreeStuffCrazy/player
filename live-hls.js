// Plex serves a live channel as an HLS playlist that keeps growing. The player's live mode reads one continuous
// MPEG-TS stream, so this follows the playlist and joins its segments end to end, starting near the live edge.

const START_SEGMENTS = 2;
const MAX_FAILURES = 5;
// A playlist that stops growing for this long has ended, whatever it says.
const STALL_MS = 30000;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// A media playlist's segments, with their sequence numbers. (A master playlist names the playlist to follow instead.)
export function parsePlaylist(text, base) {
  const lines = String(text).split(/\r?\n/).map(line => line.trim());
  const variant = lines.findIndex(line => line.startsWith('#EXT-X-STREAM-INF'));
  if (variant >= 0) {
    const uri = lines.slice(variant + 1).find(line => line && !line.startsWith('#'));
    return { variant: uri ? new URL(uri, base).href : null, segments: [], ended: false, targetMs: 0 };
  }
  const first = Number((lines.find(line => line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) || '').split(':')[1]);
  const target = Number((lines.find(line => line.startsWith('#EXT-X-TARGETDURATION:')) || '').split(':')[1]);
  const segments = [];
  for (const line of lines) {
    if (!line || line.startsWith('#')) continue;
    segments.push({ seq: (Number.isFinite(first) ? first : 0) + segments.length, url: new URL(line, base).href });
  }
  return { variant: null, segments, ended: lines.includes('#EXT-X-ENDLIST'), targetMs: Number.isFinite(target) ? target * 1000 : 0 };
}

// A ReadableStream of the channel's MPEG-TS. `isAllowed(url)` says which addresses may be fetched (the playlist's own
// server, and only its own paths), and `headers` carry the credential (never put in an address).
export function followLiveHls({ playlistUrl, fetchImpl = fetch, headers = {}, isAllowed = () => true, pollMs = 1000, stallMs = STALL_MS, startupMs = 0, onEnd = () => {}, signal } = {}) {
  let mediaUrl = playlistUrl;
  let lastSeq = -1;
  let queue = [];
  let reader = null;
  let failures = 0;
  let lastPoll = 0;
  let ended = false;
  let cancelled = false;
  let lastNew = Date.now();
  const startedAt = Date.now();
  let served = false;
  let ended_ = false;
  const finish = () => { if (!ended_) { ended_ = true; try { onEnd(); } catch { /* the end is only reported */ } } };
  const abort = new AbortController();
  signal?.addEventListener('abort', () => { cancelled = true; abort.abort(); });
  const get = async url => {
    if (!isAllowed(url)) throw Object.assign(new Error('Unexpected live stream address'), { fatal: true });
    const res = await fetchImpl(url, { headers, redirect: 'error', signal: abort.signal });
    if (!res.ok) { await res.body?.cancel(); throw new Error(`Live stream ${res.status}`); }
    return res;
  };

  async function refresh() {
    const wait = lastPoll + pollMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastPoll = Date.now();
    const text = await (await get(mediaUrl)).text();
    const parsed = parsePlaylist(text, mediaUrl);
    if (parsed.variant) { mediaUrl = parsed.variant; return refresh(); }
    if (parsed.targetMs) pollMs = Math.max(500, Math.min(parsed.targetMs / 2, 3000));
    const fresh = parsed.segments.filter(segment => segment.seq > lastSeq);
    // First time (or the server started its numbering over): begin near the live edge, not at the buffer's start.
    const take = lastSeq < 0 || (parsed.segments.length && parsed.segments[parsed.segments.length - 1].seq < lastSeq) ? parsed.segments.slice(-START_SEGMENTS) : fresh;
    if (take.length) { lastSeq = take[take.length - 1].seq; lastNew = Date.now(); served = true; }
    else if (Date.now() - lastNew > stallMs) throw Object.assign(new Error('Live stream stalled'), { fatal: true });
    queue.push(...take);
    ended = parsed.ended;
  }

  return new ReadableStream({
    async pull(controller) {
      try {
        while (!cancelled) {
          if (reader) {
            const { value, done } = await reader.read();
            if (done) { reader = null; continue; }
            controller.enqueue(value);
            return;
          }
          if (queue.length) {
            const next = queue.shift();
            try { reader = (await get(next.url)).body.getReader(); failures = 0; }
            catch (error) { if (cancelled) return; if (error.fatal || ++failures >= MAX_FAILURES) throw error; }
            continue;
          }
          if (ended) { finish(); controller.close(); return; }
          try { await refresh(); failures = 0; }
          catch (error) {
            if (cancelled) return;
            // A live session's first segment can take a while to appear: until it has, a playlist that is not there yet is waited for.
            const starting = !served && !error.fatal && Date.now() - startedAt < startupMs;
            if (!starting && (error.fatal || ++failures >= MAX_FAILURES)) throw error;
            await sleep(pollMs);
          }
        }
      } catch (error) { finish(); if (!cancelled) controller.error(error); }
    },
    async cancel() { cancelled = true; abort.abort(); finish(); await reader?.cancel().catch(() => {}); },
  });
}

// Waits for the first of the stream's data, so a stream that cannot begin fails at once (and can be reported as such)
// instead of after the response has been started. The data is then handed on with the rest.
export async function primeLiveStream(stream) {
  const reader = stream.getReader();
  let first;
  try { first = await reader.read(); } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  if (first.done) throw new Error('The live stream ended before it began');
  let sent = false;
  return new ReadableStream({
    async pull(controller) {
      if (!sent) { sent = true; controller.enqueue(first.value); return; }
      const { value, done } = await reader.read();
      if (done) controller.close(); else controller.enqueue(value);
    },
    cancel(reason) { return reader.cancel(reason); },
  });
}
