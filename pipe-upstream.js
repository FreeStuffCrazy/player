import { Readable } from 'node:stream';

// Streams a media server's response to the viewer. Whichever side ends first, the other is let go, so the
// media server (or the relay in front of it) is not left holding a response nobody is reading.
export function pipeUpstream(upstream, res, describeError = String) {
  // The viewer may have left while the response was being fetched (a page was closed, or a picture scrolled
  // away). Its "close" has already happened and will not be heard again, so the body must be let go here.
  if (res.destroyed || res.writableEnded) {
    upstream.body?.cancel().catch(() => {});
    return;
  }
  const stream = Readable.fromWeb(upstream.body);
  stream.on('error', (err) => {
    console.error(`Upstream stream error: ${describeError(err)}`);
    if (!res.headersSent) res.status(502).end();
    else res.destroy();
  });
  res.on('error', () => stream.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
