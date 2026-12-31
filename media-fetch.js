// Fetching a stream's playlists and segments, which go straight on to the viewer. A timeout on the whole request would
// cut off a segment that a slow connection needs longer for, so there are two: `answerMs` for the media server to start
// answering, and `stallMs` for it to send more when asked. In between, the body takes as long as the viewer needs.

export const MEDIA_STALL_MS = 15000;

const timedOut = message => new DOMException(message, 'TimeoutError');

export async function fetchMedia(url, init, { answerMs, stallMs = MEDIA_STALL_MS, fetchImpl = (...args) => fetch(...args) }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(timedOut('The media server took too long to answer')), answerMs);
  let response;
  try {
    response = await fetchImpl(url, { ...init, redirect: 'error', signal: controller.signal });
  } finally { clearTimeout(timer); }
  if (!response.body) return response;

  const reader = response.body.getReader();
  const letGo = reason => { controller.abort(reason); return reader.cancel(reason).catch(() => {}); };
  const body = new ReadableStream({
    async pull(stream) {
      let stall;
      try {
        const { done, value } = await Promise.race([
          reader.read(),
          new Promise((_, reject) => { stall = setTimeout(() => reject(timedOut('The media server stopped sending')), stallMs); }),
        ]);
        if (done) stream.close(); else stream.enqueue(value);
      } catch (error) {
        letGo(error);
        stream.error(error);
      } finally { clearTimeout(stall); }
    },
    cancel: letGo,
  }, { highWaterMark: 0 });
  return new Response(body, { status: response.status, headers: response.headers });
}
