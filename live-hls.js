// Plex serves a live channel as an HLS playlist that keeps growing. The player's live mode reads one continuous
// MPEG-TS stream, so this follows the playlist and joins its segments end to end, starting near the live edge.

const START_SEGMENTS = 2;
const MAX_FAILURES = 5;
// A channel that has sent nothing for this long has ended, whatever its playlist says.
const STALL_MS = 30000;
// How long the server may take to answer a request, and to send the next piece of an answer.
const REQUEST_MS = 15000;
// MPEG-TS comes in packets of this many bytes.
const PACKET = 188;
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
export function followLiveHls({ playlistUrl, fetchImpl = fetch, headers = {}, isAllowed = () => true, pollMs = 1000, stallMs = STALL_MS, requestMs = REQUEST_MS, startupMs = 0, onEnd = () => {}, signal } = {}) {
  let mediaUrl = playlistUrl;
  let lastSeq = -1;
  let queue = [];
  let segment = null; // the one being read: { reader, letGo, bytes }
  let playlistFailures = 0;
  let segmentFailures = 0; // in a row; a playlist that loads says nothing about its segments
  let lastPoll = 0;
  let ended = false;
  let cancelled = false;
  let delivered = false;
  let reported = false;
  const startedAt = Date.now();
  const finish = () => { if (!reported) { reported = true; try { onEnd(); } catch { /* the end is only reported */ } } };
  const abort = new AbortController();
  if (signal?.aborted) abort.abort(); else signal?.addEventListener('abort', () => abort.abort(), { once: true });
  // Until the first data has been sent, a transcoder that is still starting is given longer.
  const starting = () => !delivered && Date.now() - startedAt < startupMs;
  const patience = () => (delivered ? requestMs : Math.max(requestMs, startupMs - (Date.now() - startedAt)));

  // `work`, or an error if it takes too long (or the stream is stopped), when what it was waiting on is let go as well.
  async function timed(work, letGo) {
    let timer, onAbort;
    try {
      return await Promise.race([work, new Promise((_, reject) => {
        const give = message => { reject(new Error(message)); letGo(); };
        timer = setTimeout(give, patience(), 'Live stream request timed out');
        onAbort = () => give('Live stream stopped');
        if (abort.signal.aborted) onAbort(); else abort.signal.addEventListener('abort', onAbort, { once: true });
      })]);
    } finally { clearTimeout(timer); abort.signal.removeEventListener('abort', onAbort); }
  }
  async function get(url) {
    if (!isAllowed(url)) throw Object.assign(new Error('Unexpected live stream address'), { fatal: true });
    const request = new AbortController();
    const letGo = () => request.abort();
    const res = await timed(fetchImpl(url, { headers, redirect: 'error', signal: request.signal }), letGo);
    if (!res.ok) { res.body?.cancel().catch(() => {}); throw new Error(`Live stream ${res.status}`); }
    return { res, letGo };
  }

  async function refresh() {
    const wait = lastPoll + pollMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastPoll = Date.now();
    const { res, letGo } = await get(mediaUrl);
    const parsed = parsePlaylist(await timed(res.text(), letGo), mediaUrl);
    if (parsed.variant) { mediaUrl = parsed.variant; return refresh(); }
    if (parsed.targetMs) pollMs = Math.max(500, Math.min(parsed.targetMs / 2, 3000));
    const fresh = parsed.segments.filter(entry => entry.seq > lastSeq);
    // First time (or the server started its numbering over): begin near the live edge, not at the buffer's start.
    const take = lastSeq < 0 || (parsed.segments.length && parsed.segments[parsed.segments.length - 1].seq < lastSeq) ? parsed.segments.slice(-START_SEGMENTS) : fresh;
    if (take.length) lastSeq = take[take.length - 1].seq;
    queue.push(...take);
    ended = parsed.ended;
  }

  return new ReadableStream({
    async pull(controller) {
      // Measured from when data is wanted, not from the last sent: a viewer whose buffer is full asks for none.
      const wantedAt = Date.now();
      const send = data => { delivered = true; controller.enqueue(data); };
      try {
        while (!abort.signal.aborted) {
          if (Date.now() - wantedAt > (delivered ? stallMs : Math.max(stallMs, startupMs))) throw new Error('Live stream stalled');
          if (segment) {
            const { reader, letGo, bytes } = segment;
            try {
              const { value, done } = await timed(reader.read(), letGo);
              if (done) { segment = null; segmentFailures = 0; continue; }
              segment.bytes += value.byteLength;
              if (value.byteLength) { send(value); return; }
            } catch (error) {
              if (abort.signal.aborted) break;
              // The rest of the segment is lost, and the next one is gone on to. A packet cut short is filled up, so
              // that what follows still starts on a packet.
              segment = null;
              reader.cancel().catch(() => {});
              if (++segmentFailures >= MAX_FAILURES) throw error;
              if (bytes % PACKET) { send(new Uint8Array(PACKET - bytes % PACKET).fill(0xff)); return; }
            }
            continue;
          }
          if (queue.length) {
            const next = queue.shift();
            try { const { res, letGo } = await get(next.url); segment = { reader: res.body.getReader(), letGo, bytes: 0 }; }
            catch (error) { if (abort.signal.aborted) break; if (error.fatal || (++segmentFailures >= MAX_FAILURES && !starting())) throw error; }
            continue;
          }
          if (ended) { finish(); controller.close(); return; }
          try { await refresh(); playlistFailures = 0; }
          catch (error) {
            if (abort.signal.aborted) break;
            // A live session's first segment can take a while to appear: until it has, a playlist that is not there yet is waited for.
            if (error.fatal || (++playlistFailures >= MAX_FAILURES && !starting())) throw error;
            await sleep(pollMs);
          }
        }
        // Stopped by `signal`: whoever is waiting for data is told. (Cancelled, there is no one.)
        finish();
        if (!cancelled) controller.error(new Error('Live stream stopped'));
      } catch (error) { abort.abort(); finish(); if (!cancelled) controller.error(error); }
    },
    async cancel() { cancelled = true; abort.abort(); finish(); await segment?.reader.cancel().catch(() => {}); },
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
