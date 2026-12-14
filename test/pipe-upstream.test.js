import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { pipeUpstream } from '../pipe-upstream.js';

// A response with a body that is never finished, whose cancellation is recorded.
function slowUpstream() {
  const seen = { cancelled: false };
  const body = new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(16384)); return new Promise(r => setTimeout(r, 20)); },
    cancel() { seen.cancelled = true; },
  });
  return { upstream: { body }, seen };
}
const until = async (check, ms = 2000) => { const end = Date.now() + ms; while (!check() && Date.now() < end) await new Promise(r => setTimeout(r, 10)); return check(); };

test('a viewer who left while the response was fetched does not leave it open', async () => {
  const { upstream, seen } = slowUpstream();
  let handled;
  const server = http.createServer(async (req, res) => {
    // The viewer is gone before the media server's answer arrives.
    await new Promise(resolve => { res.on('close', resolve); });
    pipeUpstream(upstream, res);
    handled = true;
  });
  server.listen(0);
  await once(server, 'listening');
  const abort = new AbortController();
  const request = fetch(`http://127.0.0.1:${server.address().port}/`, { signal: abort.signal }).catch(() => {});
  await new Promise(r => setTimeout(r, 50));
  abort.abort();
  await request;
  assert.ok(await until(() => handled), 'the handler went on to hand over the response');
  assert.ok(await until(() => seen.cancelled), 'the unread response was cancelled');
  server.closeAllConnections(); server.close();
});

test('a viewer who leaves part way through cancels it too', async () => {
  const { upstream, seen } = slowUpstream();
  const server = http.createServer((req, res) => { res.writeHead(200); pipeUpstream(upstream, res); });
  server.listen(0);
  await once(server, 'listening');
  const request = http.get(`http://127.0.0.1:${server.address().port}/`);
  const [response] = await once(request, 'response');
  await once(response, 'data');
  request.destroy();
  assert.ok(await until(() => seen.cancelled), 'the response was cancelled');
  server.closeAllConnections(); server.close();
});

test('a response that is watched to the end is passed on whole', async () => {
  const upstream = { body: new Response('hello there').body };
  const server = http.createServer((req, res) => { res.writeHead(200); pipeUpstream(upstream, res); });
  server.listen(0);
  await once(server, 'listening');
  const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(await response.text(), 'hello there');
  server.closeAllConnections(); server.close();
});
